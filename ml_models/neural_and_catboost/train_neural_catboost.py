"""
FENG 497 Bitirme Projesi - M Blok Sınıf Mevcudu Tahmini
Model 4: MLPRegressor (Yapay Sinir Ağı), ExtraTreesRegressor ve
         HistGradientBoostingRegressor (Doğal Kategorik Destekli)

Bu betik:
1. MLPRegressor için processed_data/ içindeki One-Hot Encoded (_ohe.csv) verilerini
   Pipeline([('scaler', StandardScaler()), ('mlp', MLPRegressor(...))]) içinde eğitir.
2. ExtraTreesRegressor ve doğal kategorik sütun destekli HistGradientBoostingRegressor
   için Label Encoded veri setlerini (7 öznitelik) kullanır.
3. Her 3 modeli de hem Rastgele %80/%20 (5-Fold KFold) hem Kronolojik 2019-2023 -> 2024
   (YIL bazlı GroupKFold(n_splits=4)) ayrımlarında RandomizedSearchCV ile optimize eder.
4. Tüm modelleri GitHub 50 MB limitinin altında kalacak şekilde joblib.dump(..., compress=3)
   ile kaydeder.
5. metrics.json içine 3 modelin her iki ayrımdaki Oda bazlı (MSE, RMSE, MAE, R2, MAPE),
   Kat Toplamı bazlı (floor_level MAE/RMSE) ve Zirve Saat (10:20-14:30) bazlı
   (peak_hour MAE/RMSE) metriklerini kaydeder.
6. Değişken katılım katsayısı (alpha, varsayılan 0.70) destekli ve GitHub routing/ccrp.py
   uyumlu predicted_occupancy.json dosyasını (en başarılı ağaç tabanlı modelle:
   ExtraTrees veya HistGB) üretir.
7. Sahadan gelecek gerçek sensör verisiyle sürekli kalibrasyon ve yeniden eğitim için
   calibrate_and_retrain_with_sensors(...) fonksiyonunu sağlar.
8. 3 model x 2 ayrım için actual_vs_predicted.png grafiğini oluşturur.
"""

from __future__ import annotations

import json
import sys
import warnings
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.base import clone
from sklearn.ensemble import ExtraTreesRegressor, HistGradientBoostingRegressor
from sklearn.exceptions import ConvergenceWarning
from sklearn.metrics import mean_absolute_error, mean_squared_error
from sklearn.model_selection import GroupKFold, KFold, RandomizedSearchCV
from sklearn.neural_network import MLPRegressor
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

# preprocess.py yardımcılarını içe aktar
ML_MODELS_DIR = Path(__file__).resolve().parent.parent
if str(ML_MODELS_DIR) not in sys.path:
    sys.path.insert(0, str(ML_MODELS_DIR))

from preprocess import (  # noqa: E402
    FEATURE_COLS,
    TARGET_COL,
    evaluate_predictions,
    parse_time_to_minutes,
)

PROCESSED_DIR = ML_MODELS_DIR / "processed_data"
OUTPUT_DIR = Path(__file__).resolve().parent

# HistGradientBoostingRegressor için doğal kategorik sütunlar (Label Encoded)
# FEATURE_COLS = ["YIL", "DONEM", "GUN_NO", "TIMESLOT_MIN", "KAT", "DERSLIK", "KAPASITE"]
CATEGORICAL_FEATURE_NAMES: List[str] = ["DONEM", "GUN_NO", "KAT", "DERSLIK"]
CATEGORICAL_FEATURE_INDICES: List[int] = [
    FEATURE_COLS.index(col) for col in CATEGORICAL_FEATURE_NAMES
]

# Hiperparametre arama uzayları
MLP_PARAM_DISTRIBUTIONS: Dict[str, Any] = {
    "mlp__hidden_layer_sizes": [
        (64,),
        (128,),
        (64, 32),
        (128, 64),
        (128, 64, 32),
        (256, 128),
    ],
    "mlp__activation": ["relu", "tanh"],
    "mlp__alpha": [1e-4, 1e-3, 1e-2, 1e-1, 1.0, 3.0],
    "mlp__learning_rate_init": [5e-4, 1e-3, 3e-3, 1e-2],
    "mlp__batch_size": [32, 64, 128],
}

EXTRATREES_PARAM_DISTRIBUTIONS: Dict[str, Any] = {
    "n_estimators": [150, 250, 350, 500],
    "max_depth": [8, 12, 16, 20, 28, None],
    "min_samples_split": [2, 5, 10, 15, 20],
    "min_samples_leaf": [1, 2, 4, 6, 10],
    "max_features": ["sqrt", "log2", 0.7, 1.0],
}

HISTGB_PARAM_DISTRIBUTIONS: Dict[str, Any] = {
    "max_iter": [100, 200, 300, 500],
    "learning_rate": [0.02, 0.03, 0.05, 0.08, 0.12],
    "max_depth": [3, 5, 7, 10, None],
    "max_leaf_nodes": [15, 31, 63, 127],
    "min_samples_leaf": [5, 10, 20, 35, 50],
    "l2_regularization": [0.0, 0.1, 1.0, 5.0, 10.0],
    "max_bins": [128, 255],
}


def _to_jsonable(obj: Any) -> Any:
    """Numpy / tuple hiperparametre değerlerini JSON uyumlu Python tiplerine çevirir."""
    if isinstance(obj, dict):
        return {k: _to_jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_to_jsonable(v) for v in obj]
    if isinstance(obj, (np.integer,)):
        return int(obj)
    if isinstance(obj, (np.floating,)):
        return float(obj)
    if isinstance(obj, (np.bool_,)):
        return bool(obj)
    return obj


def train_and_tune_mlp(
    X_train: pd.DataFrame,
    y_train: pd.Series,
    cv_splitter: Any,
    groups: Optional[np.ndarray] = None,
    n_iter: int = 20,
    random_state: int = 42,
) -> Tuple[Pipeline, Dict[str, Any], float]:
    """StandardScaler + MLPRegressor pipeline'ını RandomizedSearchCV ile optimize eder."""
    pipe = Pipeline(
        [
            ("scaler", StandardScaler()),
            (
                "mlp",
                MLPRegressor(
                    solver="adam",
                    early_stopping=True,
                    validation_fraction=0.1,
                    n_iter_no_change=15,
                    max_iter=500,
                    random_state=random_state,
                ),
            ),
        ]
    )
    search = RandomizedSearchCV(
        estimator=pipe,
        param_distributions=MLP_PARAM_DISTRIBUTIONS,
        n_iter=n_iter,
        scoring="neg_root_mean_squared_error",
        cv=cv_splitter,
        random_state=random_state,
        n_jobs=-1,
        refit=True,
        verbose=0,
    )
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=ConvergenceWarning)
        if groups is not None:
            search.fit(X_train, y_train, groups=groups)
        else:
            search.fit(X_train, y_train)

    best_model: Pipeline = search.best_estimator_
    best_params = _to_jsonable(dict(search.best_params_))
    best_cv_rmse = float(-search.best_score_)
    return best_model, best_params, best_cv_rmse


def train_and_tune_extratrees(
    X_train: pd.DataFrame,
    y_train: pd.Series,
    cv_splitter: Any,
    groups: Optional[np.ndarray] = None,
    n_iter: int = 28,
    random_state: int = 42,
) -> Tuple[ExtraTreesRegressor, Dict[str, Any], float]:
    """ExtraTreesRegressor modelini RandomizedSearchCV ile optimize eder."""
    base_et = ExtraTreesRegressor(random_state=random_state, n_jobs=-1)
    search = RandomizedSearchCV(
        estimator=base_et,
        param_distributions=EXTRATREES_PARAM_DISTRIBUTIONS,
        n_iter=n_iter,
        scoring="neg_root_mean_squared_error",
        cv=cv_splitter,
        random_state=random_state,
        n_jobs=-1,
        refit=True,
        verbose=0,
    )
    if groups is not None:
        search.fit(X_train, y_train, groups=groups)
    else:
        search.fit(X_train, y_train)

    best_model: ExtraTreesRegressor = search.best_estimator_
    best_params = _to_jsonable(dict(search.best_params_))
    best_cv_rmse = float(-search.best_score_)
    return best_model, best_params, best_cv_rmse


def train_and_tune_histgb(
    X_train: pd.DataFrame,
    y_train: pd.Series,
    cv_splitter: Any,
    groups: Optional[np.ndarray] = None,
    n_iter: int = 32,
    random_state: int = 42,
) -> Tuple[HistGradientBoostingRegressor, Dict[str, Any], float]:
    """Doğal kategorik sütun destekli HistGradientBoostingRegressor modelini optimize eder."""
    base_hgb = HistGradientBoostingRegressor(
        categorical_features=CATEGORICAL_FEATURE_INDICES,
        early_stopping=True,
        validation_fraction=0.1,
        n_iter_no_change=20,
        random_state=random_state,
    )
    search = RandomizedSearchCV(
        estimator=base_hgb,
        param_distributions=HISTGB_PARAM_DISTRIBUTIONS,
        n_iter=n_iter,
        scoring="neg_root_mean_squared_error",
        cv=cv_splitter,
        random_state=random_state,
        n_jobs=-1,
        refit=True,
        verbose=0,
    )
    if groups is not None:
        search.fit(X_train, y_train, groups=groups)
    else:
        search.fit(X_train, y_train)

    best_model: HistGradientBoostingRegressor = search.best_estimator_
    best_params = _to_jsonable(dict(search.best_params_))
    best_cv_rmse = float(-search.best_score_)
    return best_model, best_params, best_cv_rmse


def _save_model_under_limit(
    model: Any,
    path: Path,
    max_mb: float = 50.0,
) -> float:
    """
    Modeli joblib.dump(model, path, compress=3) ile kaydeder ve GitHub 50 MB limitinin
    altında olduğunu doğrular. Gerekirse compress seviyesini artırır.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(model, path, compress=3)
    size_mb = path.stat().st_size / (1024 * 1024)
    if size_mb >= max_mb:
        joblib.dump(model, path, compress=6)
        size_mb = path.stat().st_size / (1024 * 1024)
    if size_mb >= max_mb:
        raise RuntimeError(
            f"Model boyutu ({size_mb:.2f} MB) GitHub {max_mb:.0f} MB limitini aşıyor: {path}"
        )
    return size_mb


def _predict_with_tree_uncertainty(
    model: Any,
    X_query: pd.DataFrame,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    ExtraTreesRegressor veya HistGradientBoostingRegressor için ortalama tahmin ve
    ağaçlar arası standart sapma döndürür.
    """
    if isinstance(model, ExtraTreesRegressor):
        X_values = X_query.to_numpy(dtype=float)
        tree_preds = np.array([est.predict(X_values) for est in model.estimators_])
        mean_preds = tree_preds.mean(axis=0)
        std_preds = tree_preds.std(axis=0)
        return mean_preds, std_preds

    if isinstance(model, HistGradientBoostingRegressor):
        mean_preds = np.asarray(model.predict(X_query), dtype=float)
        # Boosting aşamalarındaki son %35 ağaç tahminlerinin yayılımı (staged_predict)
        staged = np.array(list(model.staged_predict(X_query)), dtype=float)
        if staged.shape[0] >= 4:
            start_idx = max(1, int(staged.shape[0] * 0.65))
            # Aşamalar arası standart sapmayı ağaç sayısıyla ölçekle
            staged_std = staged[start_idx:].std(axis=0)
            # Ayrıca ağaçların bireysel katkı büyüklüklerinden (step diffs) belirsizlik kestirimi
            step_diffs = np.diff(staged, axis=0)
            step_std = step_diffs.std(axis=0) * np.sqrt(step_diffs.shape[0])
            std_preds = np.maximum(staged_std, step_std * 0.5)
        else:
            std_preds = np.full_like(mean_preds, 5.0)
        return mean_preds, std_preds

    raise TypeError(
        f"Desteklenmeyen ağaç modeli tipi: {type(model).__name__}. "
        "ExtraTreesRegressor veya HistGradientBoostingRegressor bekleniyor."
    )


def generate_predicted_occupancy_json(
    model: Any,
    encoders_path: Path | str = PROCESSED_DIR / "encoders.json",
    yil: int = 2024,
    donem: str = "Güz",
    gun_no: int = 2,
    timeslot_min: int = 620,
    alpha: float = 0.70,
    timestamp: Optional[str] = None,
    output_path: Optional[Path | str] = OUTPUT_DIR / "predicted_occupancy.json",
) -> Dict[str, Any]:
    """
    M Blok'taki tüm 35 sınıf (M01..M511) için en başarılı ağaç modeliyle
    (ExtraTreesRegressor veya HistGradientBoostingRegressor) tahmin üretir ve
    GitHub routing/ccrp.py ile %100 uyumlu JSON formatında kaydeder.

    Parametreler:
      - alpha: Değişken katılım katsayısı (varsayılan 0.70, sabit değildir).
    """
    if not (0.0 <= float(alpha) <= 1.5):
        raise ValueError(f"alpha makul aralıkta [0.0, 1.5] olmalıdır, verilen: {alpha}")

    with open(encoders_path, "r", encoding="utf-8") as f:
        encoders = json.load(f)

    donem_to_id: Dict[str, int] = encoders["donem_to_id"]
    if donem not in donem_to_id:
        raise ValueError(f"Bilinmeyen DONEM: {donem!r}. Geçerliler: {list(donem_to_id)}")
    donem_id = int(donem_to_id[donem])

    rooms_meta: Dict[str, Dict[str, Any]] = encoders["rooms"]

    if timestamp is None:
        hour, minute = divmod(int(timeslot_min), 60)
        timestamp = f"{int(yil):04d}-10-22T{hour:02d}:{minute:02d}:00"

    # Tüm 35 sınıf için girdi matrisi oluştur
    room_names = sorted(rooms_meta.keys())
    rows = []
    for room in room_names:
        info = rooms_meta[room]
        rows.append(
            {
                "YIL": int(yil),
                "DONEM": donem_id,
                "GUN_NO": int(gun_no),
                "TIMESLOT_MIN": int(timeslot_min),
                "KAT": int(info["kat"]),
                "DERSLIK": int(info["id"]),
                "KAPASITE": int(info["kapasite"]),
            }
        )
    X_query = pd.DataFrame(rows, columns=FEATURE_COLS)

    mean_preds, std_preds = _predict_with_tree_uncertainty(model, X_query)

    occupancy: Dict[str, Dict[str, Any]] = {}
    for i, room in enumerate(room_names):
        info = rooms_meta[room]
        node_id = info["node_id"]  # Örn: "M01", "M101", "M511"
        kapasite = int(info["kapasite"])

        y_hat = float(mean_preds[i])
        tree_std = float(std_preds[i])

        raw_enrolled_pred = int(np.clip(round(y_hat), 0, kapasite))
        count = int(np.clip(round(float(alpha) * raw_enrolled_pred), 0, kapasite))

        # Ağaçlar arası standart sapmadan [0.50, 0.95] aralığında güven skoru
        # std=0 -> 0.95; std >= 0.50 * kapasite -> 0.50
        norm_uncertainty = tree_std / max(kapasite * 0.5, 1.0)
        confidence = float(np.clip(0.95 - 0.45 * norm_uncertainty, 0.50, 0.95))

        occupancy[node_id] = {
            "count": count,
            "raw_enrolled_pred": raw_enrolled_pred,
            "confidence": round(confidence, 4),
        }

    payload: Dict[str, Any] = {
        "building": "M",
        "timestamp": timestamp,
        "model": type(model).__name__,
        "attendance_alpha": round(float(alpha), 4),
        "source": "ml_model (sensor-free / prior)",
        "query": {
            "YIL": int(yil),
            "DONEM": donem,
            "GUN_NO": int(gun_no),
            "TIMESLOT_MIN": int(timeslot_min),
        },
        "occupancy": occupancy,
    }

    if output_path is not None:
        out_p = Path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        with open(out_p, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)

    return payload


def _prepare_sensor_features(
    sensor_df: pd.DataFrame,
    encoders: Dict[str, Any],
    ohe_columns: Optional[List[str]] = None,
) -> Tuple[pd.DataFrame, np.ndarray, np.ndarray]:
    """
    Sensör CSV'sini (kodlanmış veya ham metin sütunlarıyla) Label Encoded veya OHE
    model girdi formatına çevirir.
    Dönüş: (X_sensor, y_sensor, kapasite_arr)
    """
    df = sensor_df.copy()
    if "y_sensor" not in df.columns:
        raise ValueError("Sensör CSV dosyasında 'y_sensor' sütunu bulunmalıdır.")

    if "TIMESLOT_MIN" not in df.columns and "BASLANGIC_SAATI" in df.columns:
        df["TIMESLOT_MIN"] = df["BASLANGIC_SAATI"].map(parse_time_to_minutes)

    donem_to_id = encoders["donem_to_id"]
    id_to_donem = {int(v): k for k, v in donem_to_id.items()}
    derslik_to_id = encoders["derslik_to_id"]
    id_to_derslik = {int(v): k for k, v in derslik_to_id.items()}
    node_id_to_derslik = encoders["node_id_to_derslik"]
    rooms_meta = encoders["rooms"]

    # DONEM hem metin hem id olarak hazırla
    if df["DONEM"].dtype == object or str(df["DONEM"].dtype) == "str":
        donem_str = df["DONEM"].astype(str).str.strip()
        df["DONEM"] = donem_str.map(donem_to_id)
    else:
        donem_str = df["DONEM"].astype(int).map(id_to_donem)

    # DERSLIK hem metin hem id olarak hazırla; KAT/KAPASITE eksikse encoders'dan tamamla
    if df["DERSLIK"].dtype == object or str(df["DERSLIK"].dtype) == "str":
        derslik_str = df["DERSLIK"].astype(str).str.strip().map(
            lambda r: node_id_to_derslik.get(r, r)
        )
        if "KAT" not in df.columns:
            df["KAT"] = derslik_str.map(lambda r: rooms_meta[r]["kat"])
        if "KAPASITE" not in df.columns:
            df["KAPASITE"] = derslik_str.map(lambda r: rooms_meta[r]["kapasite"])
        df["DERSLIK"] = derslik_str.map(derslik_to_id)
    else:
        derslik_str = df["DERSLIK"].astype(int).map(id_to_derslik)
        if "KAT" not in df.columns:
            df["KAT"] = derslik_str.map(lambda r: rooms_meta[r]["kat"])
        if "KAPASITE" not in df.columns:
            df["KAPASITE"] = derslik_str.map(lambda r: rooms_meta[r]["kapasite"])

    missing_cols = [c for c in FEATURE_COLS if c not in df.columns]
    if missing_cols:
        raise ValueError(f"Sensör CSV'sinde eksik öznitelik sütunları: {missing_cols}")

    kapasite_arr = df["KAPASITE"].to_numpy(dtype=float)
    y_sensor = df["y_sensor"].to_numpy(dtype=float)

    if ohe_columns is None:
        X_sensor = df[FEATURE_COLS].astype(float)
        return X_sensor, y_sensor, kapasite_arr

    # OHE (MLP Pipeline) için 43 sütunlu matris üret
    ohe_df = pd.DataFrame(0.0, index=df.index, columns=ohe_columns)
    for num_col in ["YIL", "GUN_NO", "TIMESLOT_MIN", "KAT", "KAPASITE"]:
        if num_col in ohe_df.columns:
            ohe_df[num_col] = df[num_col].astype(float)
    for idx, d_val in zip(df.index, donem_str):
        col_name = f"DONEM_{d_val}"
        if col_name in ohe_df.columns:
            ohe_df.at[idx, col_name] = 1.0
    for idx, r_val in zip(df.index, derslik_str):
        col_name = f"DERSLIK_{r_val}"
        if col_name in ohe_df.columns:
            ohe_df.at[idx, col_name] = 1.0
    return ohe_df, y_sensor, kapasite_arr


def calibrate_and_retrain_with_sensors(
    model_path: Path | str,
    sensor_csv_path: Path | str,
    sensor_weight: float = 5.0,
    save_path: Optional[Path | str] = None,
    train_csv_path: Optional[Path | str] = None,
    encoders_path: Path | str = PROCESSED_DIR / "encoders.json",
) -> Dict[str, Any]:
    """
    Sahadan gerçek sensör verisi (y_sensor) geldiğinde sürekli kalibrasyon ve yeniden eğitim:
      (a) Mevcut modelin sensör verisi üzerindeki ön-kalibrasyon hatasını (MAE/RMSE) ölçer.
      (b) Ampirik gerçek katılım oranını (alpha_calibrated = sum(y_sensor) / sum(y_pred_prior))
          hesaplar.
      (c) Sensör kayıtlarını yüksek sample_weight (varsayılan 5.0) ile tarihsel eğitim
          verisine ekleyip modeli yeniden eğitir ve compress=3 ile kaydeder.

    Not: ExtraTreesRegressor, HistGradientBoostingRegressor ve MLP Pipeline (OHE)
    modellerinin tümünü destekler.
    """
    model_path = Path(model_path)
    sensor_csv_path = Path(sensor_csv_path)
    save_path = (
        Path(save_path)
        if save_path is not None
        else model_path.with_name(f"{model_path.stem}_calibrated.joblib")
    )

    with open(encoders_path, "r", encoding="utf-8") as f:
        encoders = json.load(f)

    prior_model = joblib.load(model_path)
    is_mlp_pipeline = isinstance(prior_model, Pipeline)

    if train_csv_path is None:
        train_csv_path = (
            PROCESSED_DIR / "train_chronological_ohe.csv"
            if is_mlp_pipeline
            else PROCESSED_DIR / "train_chronological.csv"
        )
    hist_df = pd.read_csv(train_csv_path, encoding="utf-8")

    ohe_cols: Optional[List[str]] = None
    if is_mlp_pipeline:
        ohe_cols = [c for c in hist_df.columns if c != TARGET_COL]
        X_hist = hist_df[ohe_cols].astype(float)
    else:
        X_hist = hist_df[FEATURE_COLS].astype(float)
    y_hist = hist_df[TARGET_COL].to_numpy(dtype=float)

    sensor_df = pd.read_csv(sensor_csv_path, encoding="utf-8-sig")
    X_sensor, y_sensor, kapasite_arr = _prepare_sensor_features(
        sensor_df, encoders, ohe_columns=ohe_cols
    )

    # (a) Mevcut modelle sensör hatası karşılaştırması
    y_pred_prior = prior_model.predict(X_sensor)
    pre_mae = float(mean_absolute_error(y_sensor, y_pred_prior))
    pre_rmse = float(np.sqrt(mean_squared_error(y_sensor, y_pred_prior)))

    # (b) Ampirik gerçek katılım oranı (alpha_calibrated)
    denom = float(np.sum(np.maximum(y_pred_prior, 1e-6)))
    alpha_calibrated = float(np.clip(np.sum(y_sensor) / denom, 0.10, 1.20))

    y_pred_alpha_scaled = np.clip(alpha_calibrated * y_pred_prior, 0.0, kapasite_arr)
    alpha_scaled_mae = float(mean_absolute_error(y_sensor, y_pred_alpha_scaled))
    alpha_scaled_rmse = float(
        np.sqrt(mean_squared_error(y_sensor, y_pred_alpha_scaled))
    )

    # (c) Yüksek sample_weight ile sensör kayıtlarını eğitim verisine ekleyip yeniden eğit
    X_combined = pd.concat([X_hist, X_sensor], ignore_index=True)
    y_combined = np.concatenate([y_hist, y_sensor])
    sample_weights = np.concatenate(
        [
            np.ones(len(X_hist), dtype=float),
            np.full(len(X_sensor), float(sensor_weight), dtype=float),
        ]
    )

    retrained_model = clone(prior_model)
    if is_mlp_pipeline:
        try:
            with warnings.catch_warnings():
                warnings.filterwarnings("ignore", category=ConvergenceWarning)
                retrained_model.fit(
                    X_combined, y_combined, mlp__sample_weight=sample_weights
                )
        except TypeError:
            # Eski sklearn MLPRegressor sürümleri için ağırlıklı örnekleme yedeği
            repeat_k = max(1, int(round(float(sensor_weight))))
            X_rep = pd.concat([X_hist] + [X_sensor] * repeat_k, ignore_index=True)
            y_rep = np.concatenate([y_hist] + [y_sensor] * repeat_k)
            with warnings.catch_warnings():
                warnings.filterwarnings("ignore", category=ConvergenceWarning)
                retrained_model.fit(X_rep, y_rep)
    else:
        retrained_model.fit(X_combined, y_combined, sample_weight=sample_weights)

    size_mb = _save_model_under_limit(retrained_model, save_path, max_mb=50.0)

    y_pred_post = retrained_model.predict(X_sensor)
    post_mae = float(mean_absolute_error(y_sensor, y_pred_post))
    post_rmse = float(np.sqrt(mean_squared_error(y_sensor, y_pred_post)))

    return {
        "timestamp": datetime.now().isoformat(timespec="seconds"),
        "model_type": type(retrained_model).__name__,
        "n_historical_rows": int(len(X_hist)),
        "n_sensor_rows": int(len(X_sensor)),
        "sensor_weight": float(sensor_weight),
        "pre_calibration": {
            "mae": round(pre_mae, 4),
            "rmse": round(pre_rmse, 4),
        },
        "alpha_calibrated": round(alpha_calibrated, 4),
        "alpha_scaled_only": {
            "mae": round(alpha_scaled_mae, 4),
            "rmse": round(alpha_scaled_rmse, 4),
        },
        "post_retrain_on_sensor": {
            "mae": round(post_mae, 4),
            "rmse": round(post_rmse, 4),
        },
        "saved_model_path": str(save_path),
        "saved_model_size_mb": round(size_mb, 4),
    }


def plot_actual_vs_predicted(
    results: Dict[str, Dict[str, Any]],
    out_path: Path,
) -> None:
    """
    3 model (MLPRegressor, ExtraTreesRegressor, HistGradientBoostingRegressor) x 2 ayrım
    (Random 80/20 ve Chronological 2024) için 3x2 Actual vs. Predicted grafiği çizer.
    """
    model_specs = [
        ("mlp", "MLPRegressor (OHE + StandardScaler)", "#7c3aed", "#9333ea"),
        ("extratrees", "ExtraTreesRegressor (Label Encoded)", "#2563eb", "#0284c7"),
        (
            "histgb",
            "HistGradientBoostingRegressor (Native Categorical)",
            "#059669",
            "#0d9488",
        ),
    ]

    fig, axes = plt.subplots(3, 2, figsize=(13.5, 15.2), dpi=150)

    for row_idx, (key, label, color_rand, color_chrono) in enumerate(model_specs):
        panels = [
            (
                axes[row_idx, 0],
                results[key]["random_80_20"],
                f"{label}\nRandom 80/20 Split (Test Set)",
                color_rand,
            ),
            (
                axes[row_idx, 1],
                results[key]["chronological_2024"],
                f"{label}\nChronological Split (2019–2023 → 2024 Test)",
                color_chrono,
            ),
        ]
        for ax, data, title, color in panels:
            y_t = data["y_true"]
            y_p = data["y_pred"]
            m = data["metrics"]
            max_val = max(float(np.max(y_t)), float(np.max(y_p)), 105.0)

            ax.scatter(
                y_t,
                y_p,
                alpha=0.35,
                s=16,
                color=color,
                edgecolors="none",
                label="Test samples",
            )
            ax.plot(
                [0, max_val],
                [0, max_val],
                linestyle="--",
                color="#dc2626",
                linewidth=1.5,
                label="Ideal (y = x)",
            )
            ax.set_title(title, fontsize=10.5, fontweight="bold")
            ax.set_xlabel("Actual OGRENCI_MODEL", fontsize=9.5)
            ax.set_ylabel("Predicted OGRENCI_MODEL", fontsize=9.5)
            ax.set_xlim(0, max_val + 3)
            ax.set_ylim(0, max_val + 3)
            ax.grid(True, linestyle=":", alpha=0.5)
            ax.legend(loc="lower right", fontsize=8.5)

            rl = m["room_level"]
            fl = m["floor_level"]
            pk = m["peak_hour"]
            text = (
                f"Room RMSE : {rl['rmse']:.2f}\n"
                f"Room MAE  : {rl['mae']:.2f}\n"
                f"Room R²   : {rl['r2']:.4f}\n"
                f"Floor MAE : {fl['mae']:.2f}\n"
                f"Peak MAE  : {pk['mae']:.2f}"
            )
            ax.text(
                0.035,
                0.96,
                text,
                transform=ax.transAxes,
                fontsize=8.3,
                verticalalignment="top",
                family="monospace",
                bbox=dict(
                    boxstyle="round,pad=0.4",
                    facecolor="white",
                    alpha=0.88,
                    edgecolor="#cbd5e1",
                ),
            )

    fig.suptitle(
        "Model 4: MLPRegressor, ExtraTreesRegressor & HistGradientBoostingRegressor\n"
        "Actual vs. Predicted Classroom Occupancy (M Blok)",
        fontsize=13,
        fontweight="bold",
        y=0.99,
    )
    plt.tight_layout(rect=[0, 0, 1, 0.965])
    fig.savefig(out_path, dpi=150)
    plt.close(fig)


def _baseline_delta(
    metrics_dict: Dict[str, Any],
    baselines: Dict[str, Any],
    split_key: str,
) -> Dict[str, float]:
    rmse = metrics_dict["room_level"]["rmse"]
    rc_rmse = baselines[split_key]["room_capacity_baseline"]["room_level"]["rmse"]
    hm_rmse = baselines[split_key]["historical_mean_baseline"]["room_level"]["rmse"]
    return {
        "vs_room_capacity_rmse_delta": round(rmse - rc_rmse, 4),
        "vs_historical_mean_rmse_delta": round(rmse - hm_rmse, 4),
    }


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    # 1. İşlenmiş veri setlerini yükle (Label Encoded & OHE)
    train_rand = pd.read_csv(PROCESSED_DIR / "train_random_80_20.csv")
    test_rand = pd.read_csv(PROCESSED_DIR / "test_random_80_20.csv")
    train_chrono = pd.read_csv(PROCESSED_DIR / "train_chronological.csv")
    test_chrono = pd.read_csv(PROCESSED_DIR / "test_chronological.csv")

    train_rand_ohe = pd.read_csv(PROCESSED_DIR / "train_random_80_20_ohe.csv")
    test_rand_ohe = pd.read_csv(PROCESSED_DIR / "test_random_80_20_ohe.csv")
    train_chrono_ohe = pd.read_csv(PROCESSED_DIR / "train_chronological_ohe.csv")
    test_chrono_ohe = pd.read_csv(PROCESSED_DIR / "test_chronological_ohe.csv")

    # Satır hizalaması doğrulaması (evaluate_predictions df_meta için)
    assert np.array_equal(
        test_rand[TARGET_COL].to_numpy(), test_rand_ohe[TARGET_COL].to_numpy()
    ), "test_random_80_20 ve _ohe satır hizalaması uyuşmuyor!"
    assert np.array_equal(
        test_chrono[TARGET_COL].to_numpy(), test_chrono_ohe[TARGET_COL].to_numpy()
    ), "test_chronological ve _ohe satır hizalaması uyuşmuyor!"

    ohe_feature_cols = [c for c in train_rand_ohe.columns if c != TARGET_COL]

    with open(PROCESSED_DIR / "baselines_metrics.json", "r", encoding="utf-8") as f:
        baselines = json.load(f)

    kf = KFold(n_splits=5, shuffle=True, random_state=42)
    gkf = GroupKFold(n_splits=4)
    groups_chrono = train_chrono["YIL"].to_numpy()
    groups_chrono_ohe = train_chrono_ohe["YIL"].to_numpy()

    y_test_rand = test_rand[TARGET_COL].to_numpy(dtype=float)
    y_test_chrono = test_chrono[TARGET_COL].to_numpy(dtype=float)

    plot_data: Dict[str, Dict[str, Any]] = {}
    metrics_models: Dict[str, Dict[str, Any]] = {}
    baseline_comparisons: Dict[str, Dict[str, Any]] = {}

    # ------------------------------------------------------------------
    # MODEL A: MLPRegressor (OHE + StandardScaler Pipeline)
    # ------------------------------------------------------------------
    print("[1/6] MLPRegressor (Random 80/20, 5-Fold KFold) eğitiliyor...")
    mlp_rand, mlp_params_rand, mlp_cv_rand = train_and_tune_mlp(
        train_rand_ohe[ohe_feature_cols],
        train_rand_ohe[TARGET_COL],
        cv_splitter=kf,
        n_iter=20,
        random_state=42,
    )
    mlp_rand_path = OUTPUT_DIR / "mlp_model_random_80_20.joblib"
    mlp_rand_size = _save_model_under_limit(mlp_rand, mlp_rand_path)
    y_pred_mlp_rand = mlp_rand.predict(test_rand_ohe[ohe_feature_cols])
    m_mlp_rand = evaluate_predictions(test_rand, y_test_rand, y_pred_mlp_rand)
    m_mlp_rand["cv_strategy"] = "KFold(n_splits=5, shuffle=True, random_state=42)"
    m_mlp_rand["best_cv_rmse"] = round(mlp_cv_rand, 4)
    m_mlp_rand["best_params"] = mlp_params_rand
    m_mlp_rand["model_size_mb"] = round(mlp_rand_size, 4)

    print("[2/6] MLPRegressor (Chronological 2019-2023 -> 2024, GroupKFold) eğitiliyor...")
    mlp_chrono, mlp_params_chrono, mlp_cv_chrono = train_and_tune_mlp(
        train_chrono_ohe[ohe_feature_cols],
        train_chrono_ohe[TARGET_COL],
        cv_splitter=gkf,
        groups=groups_chrono_ohe,
        n_iter=20,
        random_state=42,
    )
    mlp_chrono_path = OUTPUT_DIR / "mlp_model_chronological.joblib"
    mlp_chrono_size = _save_model_under_limit(mlp_chrono, mlp_chrono_path)
    y_pred_mlp_chrono = mlp_chrono.predict(test_chrono_ohe[ohe_feature_cols])
    m_mlp_chrono = evaluate_predictions(test_chrono, y_test_chrono, y_pred_mlp_chrono)
    m_mlp_chrono["cv_strategy"] = "GroupKFold(n_splits=4) grouped by YIL"
    m_mlp_chrono["best_cv_rmse"] = round(mlp_cv_chrono, 4)
    m_mlp_chrono["best_params"] = mlp_params_chrono
    m_mlp_chrono["model_size_mb"] = round(mlp_chrono_size, 4)

    metrics_models["mlp"] = {
        "random_80_20": m_mlp_rand,
        "chronological_2024": m_mlp_chrono,
    }
    baseline_comparisons["mlp"] = {
        "random_80_20": _baseline_delta(m_mlp_rand, baselines, "random_80_20"),
        "chronological_2024": _baseline_delta(
            m_mlp_chrono, baselines, "chronological_2024"
        ),
    }
    plot_data["mlp"] = {
        "random_80_20": {
            "y_true": y_test_rand,
            "y_pred": y_pred_mlp_rand,
            "metrics": m_mlp_rand,
        },
        "chronological_2024": {
            "y_true": y_test_chrono,
            "y_pred": y_pred_mlp_chrono,
            "metrics": m_mlp_chrono,
        },
    }

    # ------------------------------------------------------------------
    # MODEL B: ExtraTreesRegressor (Label Encoded)
    # ------------------------------------------------------------------
    print("[3/6] ExtraTreesRegressor (Random 80/20, 5-Fold KFold) eğitiliyor...")
    et_rand, et_params_rand, et_cv_rand = train_and_tune_extratrees(
        train_rand[FEATURE_COLS],
        train_rand[TARGET_COL],
        cv_splitter=kf,
        n_iter=28,
        random_state=42,
    )
    et_rand_path = OUTPUT_DIR / "extratrees_model_random_80_20.joblib"
    et_rand_size = _save_model_under_limit(et_rand, et_rand_path)
    y_pred_et_rand = et_rand.predict(test_rand[FEATURE_COLS])
    m_et_rand = evaluate_predictions(test_rand, y_test_rand, y_pred_et_rand)
    m_et_rand["cv_strategy"] = "KFold(n_splits=5, shuffle=True, random_state=42)"
    m_et_rand["best_cv_rmse"] = round(et_cv_rand, 4)
    m_et_rand["best_params"] = et_params_rand
    m_et_rand["model_size_mb"] = round(et_rand_size, 4)
    m_et_rand["feature_importances"] = {
        col: round(float(imp), 4)
        for col, imp in zip(FEATURE_COLS, et_rand.feature_importances_)
    }

    print(
        "[4/6] ExtraTreesRegressor (Chronological 2019-2023 -> 2024, GroupKFold) eğitiliyor..."
    )
    et_chrono, et_params_chrono, et_cv_chrono = train_and_tune_extratrees(
        train_chrono[FEATURE_COLS],
        train_chrono[TARGET_COL],
        cv_splitter=gkf,
        groups=groups_chrono,
        n_iter=28,
        random_state=42,
    )
    et_chrono_path = OUTPUT_DIR / "extratrees_model_chronological.joblib"
    et_chrono_size = _save_model_under_limit(et_chrono, et_chrono_path)
    y_pred_et_chrono = et_chrono.predict(test_chrono[FEATURE_COLS])
    m_et_chrono = evaluate_predictions(test_chrono, y_test_chrono, y_pred_et_chrono)
    m_et_chrono["cv_strategy"] = "GroupKFold(n_splits=4) grouped by YIL"
    m_et_chrono["best_cv_rmse"] = round(et_cv_chrono, 4)
    m_et_chrono["best_params"] = et_params_chrono
    m_et_chrono["model_size_mb"] = round(et_chrono_size, 4)
    m_et_chrono["feature_importances"] = {
        col: round(float(imp), 4)
        for col, imp in zip(FEATURE_COLS, et_chrono.feature_importances_)
    }

    metrics_models["extratrees"] = {
        "random_80_20": m_et_rand,
        "chronological_2024": m_et_chrono,
    }
    baseline_comparisons["extratrees"] = {
        "random_80_20": _baseline_delta(m_et_rand, baselines, "random_80_20"),
        "chronological_2024": _baseline_delta(
            m_et_chrono, baselines, "chronological_2024"
        ),
    }
    plot_data["extratrees"] = {
        "random_80_20": {
            "y_true": y_test_rand,
            "y_pred": y_pred_et_rand,
            "metrics": m_et_rand,
        },
        "chronological_2024": {
            "y_true": y_test_chrono,
            "y_pred": y_pred_et_chrono,
            "metrics": m_et_chrono,
        },
    }

    # ------------------------------------------------------------------
    # MODEL C: HistGradientBoostingRegressor (Doğal Kategorik Destekli)
    # ------------------------------------------------------------------
    print(
        "[5/6] HistGradientBoostingRegressor (Random 80/20, 5-Fold KFold) eğitiliyor..."
    )
    hgb_rand, hgb_params_rand, hgb_cv_rand = train_and_tune_histgb(
        train_rand[FEATURE_COLS],
        train_rand[TARGET_COL],
        cv_splitter=kf,
        n_iter=32,
        random_state=42,
    )
    hgb_rand_path = OUTPUT_DIR / "histgb_model_random_80_20.joblib"
    hgb_rand_size = _save_model_under_limit(hgb_rand, hgb_rand_path)
    y_pred_hgb_rand = hgb_rand.predict(test_rand[FEATURE_COLS])
    m_hgb_rand = evaluate_predictions(test_rand, y_test_rand, y_pred_hgb_rand)
    m_hgb_rand["cv_strategy"] = "KFold(n_splits=5, shuffle=True, random_state=42)"
    m_hgb_rand["best_cv_rmse"] = round(hgb_cv_rand, 4)
    m_hgb_rand["best_params"] = hgb_params_rand
    m_hgb_rand["model_size_mb"] = round(hgb_rand_size, 4)

    print(
        "[6/6] HistGradientBoostingRegressor (Chronological 2019-2023 -> 2024, GroupKFold) eğitiliyor..."
    )
    hgb_chrono, hgb_params_chrono, hgb_cv_chrono = train_and_tune_histgb(
        train_chrono[FEATURE_COLS],
        train_chrono[TARGET_COL],
        cv_splitter=gkf,
        groups=groups_chrono,
        n_iter=32,
        random_state=42,
    )
    hgb_chrono_path = OUTPUT_DIR / "histgb_model_chronological.joblib"
    hgb_chrono_size = _save_model_under_limit(hgb_chrono, hgb_chrono_path)
    y_pred_hgb_chrono = hgb_chrono.predict(test_chrono[FEATURE_COLS])
    m_hgb_chrono = evaluate_predictions(test_chrono, y_test_chrono, y_pred_hgb_chrono)
    m_hgb_chrono["cv_strategy"] = "GroupKFold(n_splits=4) grouped by YIL"
    m_hgb_chrono["best_cv_rmse"] = round(hgb_cv_chrono, 4)
    m_hgb_chrono["best_params"] = hgb_params_chrono
    m_hgb_chrono["model_size_mb"] = round(hgb_chrono_size, 4)

    metrics_models["histgb"] = {
        "random_80_20": m_hgb_rand,
        "chronological_2024": m_hgb_chrono,
    }
    baseline_comparisons["histgb"] = {
        "random_80_20": _baseline_delta(m_hgb_rand, baselines, "random_80_20"),
        "chronological_2024": _baseline_delta(
            m_hgb_chrono, baselines, "chronological_2024"
        ),
    }
    plot_data["histgb"] = {
        "random_80_20": {
            "y_true": y_test_rand,
            "y_pred": y_pred_hgb_rand,
            "metrics": m_hgb_rand,
        },
        "chronological_2024": {
            "y_true": y_test_chrono,
            "y_pred": y_pred_hgb_chrono,
            "metrics": m_hgb_chrono,
        },
    }

    # En başarılı modelleri belirle (Room RMSE bazlı)
    best_rand_key = min(
        metrics_models.keys(),
        key=lambda k: metrics_models[k]["random_80_20"]["room_level"]["rmse"],
    )
    best_chrono_key = min(
        metrics_models.keys(),
        key=lambda k: metrics_models[k]["chronological_2024"]["room_level"]["rmse"],
    )

    # predicted_occupancy.json için en başarılı ağaç modeli (ExtraTrees veya HistGB)
    best_tree_chrono_key = min(
        ["extratrees", "histgb"],
        key=lambda k: metrics_models[k]["chronological_2024"]["room_level"]["rmse"],
    )
    best_tree_chrono_model = (
        et_chrono if best_tree_chrono_key == "extratrees" else hgb_chrono
    )

    # 2. metrics.json kaydet
    all_metrics = {
        "model_family": (
            "Neural & Tree Ensembles (MLPRegressor, ExtraTreesRegressor, "
            "HistGradientBoostingRegressor)"
        ),
        "feature_columns": FEATURE_COLS,
        "ohe_feature_columns": ohe_feature_cols,
        "histgb_categorical_features": CATEGORICAL_FEATURE_NAMES,
        "target_column": TARGET_COL,
        "best_random_80_20_model": best_rand_key,
        "best_chronological_model": best_chrono_key,
        "occupancy_json_model": f"{best_tree_chrono_key} (chronological_2024)",
        "models": metrics_models,
        "baseline_comparison": baseline_comparisons,
    }
    with open(OUTPUT_DIR / "metrics.json", "w", encoding="utf-8") as f:
        json.dump(all_metrics, f, ensure_ascii=False, indent=2)

    # 3. predicted_occupancy.json üret (varsayılan alpha=0.70, routing/ccrp.py uyumlu)
    print(
        f"\n[*] predicted_occupancy.json üretiliyor (seçilen model: {best_tree_chrono_key}, alpha=0.70)..."
    )
    occ_payload = generate_predicted_occupancy_json(
        model=best_tree_chrono_model,
        encoders_path=PROCESSED_DIR / "encoders.json",
        yil=2024,
        donem="Güz",
        gun_no=2,
        timeslot_min=620,  # 10:20 zirve saat örneği
        alpha=0.70,
        output_path=OUTPUT_DIR / "predicted_occupancy.json",
    )

    # 4. actual_vs_predicted.png çiz
    print("[*] actual_vs_predicted.png çiziliyor...")
    plot_actual_vs_predicted(plot_data, OUTPUT_DIR / "actual_vs_predicted.png")

    # 5. Özet tablo yazdır
    print("\n=== Model 4 (MLP, ExtraTrees, HistGradientBoosting) Sonuç Özeti ===")
    for model_key in ["mlp", "extratrees", "histgb"]:
        for split_label, split_key in [
            ("Random 80/20", "random_80_20"),
            ("Chrono 2024 ", "chronological_2024"),
        ]:
            m = metrics_models[model_key][split_key]
            rl, fl, pk = m["room_level"], m["floor_level"], m["peak_hour"]
            print(
                f"{model_key:11s} | {split_label} | CV RMSE={m['best_cv_rmse']:6.2f} | "
                f"Room RMSE={rl['rmse']:6.2f}, MAE={rl['mae']:5.2f}, R2={rl['r2']:.4f}, MAPE={rl['mape']:5.2f}% | "
                f"Floor MAE={fl['mae']:6.2f}, RMSE={fl['rmse']:6.2f} | "
                f"Peak MAE={pk['mae']:5.2f}, RMSE={pk['rmse']:6.2f} | "
                f"Size={m['model_size_mb']:.3f} MB"
            )
    print(
        f"\n[OK] En iyi Random 80/20: {best_rand_key} | En iyi Chrono 2024: {best_chrono_key} | "
        f"Occupancy JSON modeli: {best_tree_chrono_key}"
    )
    print(
        f"[OK] predicted_occupancy.json -> {len(occ_payload['occupancy'])} sınıf "
        f"(alpha={occ_payload['attendance_alpha']}, toplam tahmini kişi="
        f"{sum(v['count'] for v in occ_payload['occupancy'].values())})"
    )


if __name__ == "__main__":
    main()
