"""
FENG 497 Bitirme Projesi - M Blok Sınıf Mevcudu Tahmini
Model 3: Klasik Regresyon Ailesi — KNeighborsRegressor, SVR, Ridge, LinearRegression
(ml_models/classical_models/train_classical.py)

Bu betik:
1. Mesafe/çekirdek/doğrusal modellerde yapay sıralama hatasını önlemek için
   processed_data/ içindeki One-Hot Encoded veri setlerini
   (X_train_random_80_20_ohe.csv, X_test_random_80_20_ohe.csv,
    X_train_chronological_ohe.csv, X_test_chronological_ohe.csv) ve encoders.json
   dosyasını okur.
2. Veri sızıntısını önlemek için StandardScaler() adımını tüm modellerde
   scikit-learn Pipeline içine yerleştirir.
3. 4 modeli (KNN, SVR, Ridge, LinearRegression) hem Rastgele %80/%20
   (5-Fold KFold) hem Kronolojik 2019–2023 -> 2024 (YIL bazlı GroupKFold(n_splits=4))
   ayrımlarında GridSearchCV ile optimize eder (KNN için k değerleri, ağırlıklar ve
   Manhattan/Öklid mesafeleri detaylı taranır).
4. En iyi modelleri joblib.dump(model, path, compress=3) ile kaydeder.
5. metrics.json içine 4 modelin her iki ayrımdaki Oda bazlı (MSE, RMSE, MAE, R2, MAPE),
   Kat Toplamı bazlı (floor_level MAE/RMSE) ve Zirve Saat bazlı (peak_hour 10:20–14:30
   MAE/RMSE) metriklerini ve baz/önceki model karşılaştırmalarını kaydeder.
6. Değişken katılım katsayısı (alpha, varsayılan 0.70) destekli ve GitHub reposundaki
   routing/ccrp.py ile %100 uyumlu predicted_occupancy.json dosyasını en iyi klasik
   model (KNN) üzerinden komşu varyansından [0.50, 0.95] güven skoruyla üretir.
7. Sahadan gelecek gerçek sensör verileriyle sürekli kalibrasyon ve yeniden eğitim için
   calibrate_and_retrain_with_sensors(...) fonksiyonunu (KNN için ağırlıklı çoğaltma,
   Ridge/SVR/LinearRegression için sample_weight) sağlar.
8. actual_vs_predicted.png grafiğini (4x2: 4 model x 2 ayrım) üretir.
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
from sklearn.linear_model import LinearRegression, Ridge
from sklearn.metrics import mean_absolute_error, mean_squared_error
from sklearn.model_selection import GridSearchCV, GroupKFold, KFold
from sklearn.neighbors import KNeighborsRegressor
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import SVR

# preprocess.py yardımcılarını içe aktar
ML_MODELS_DIR = Path(__file__).resolve().parent.parent
if str(ML_MODELS_DIR) not in sys.path:
    sys.path.insert(0, str(ML_MODELS_DIR))

from preprocess import (  # noqa: E402
    TARGET_COL,
    evaluate_predictions,
    parse_time_to_minutes,
)

PROCESSED_DIR = ML_MODELS_DIR / "processed_data"
RF_METRICS_PATH = ML_MODELS_DIR / "random_forest" / "metrics.json"
GB_METRICS_PATH = ML_MODELS_DIR / "gradient_boosting" / "metrics.json"
OUTPUT_DIR = Path(__file__).resolve().parent


# --- Model ve GridSearchCV Parametre Uzayları ---

def build_model_specs() -> List[Tuple[str, str, str, Pipeline, Dict[str, Any]]]:
    """
    4 klasik regresyon modeli için (key, label, file_prefix, pipeline, param_grid)
    tanımlarını döndürür. Her modelde StandardScaler Pipeline içindedir.
    """
    knn_pipe = Pipeline(
        [
            ("scaler", StandardScaler()),
            ("model", KNeighborsRegressor(metric="minkowski", n_jobs=1)),
        ]
    )
    # Proposal'da kNN ana modellerden biri: k değerleri, ağırlık ve Manhattan(p=1)/Öklid(p=2) detaylı taranır
    knn_grid: Dict[str, Any] = {
        "model__n_neighbors": [3, 5, 7, 9, 11, 15, 21, 31, 45],
        "model__weights": ["uniform", "distance"],
        "model__p": [1, 2],
    }

    svr_pipe = Pipeline(
        [
            ("scaler", StandardScaler()),
            ("model", SVR(kernel="rbf", cache_size=500)),
        ]
    )
    svr_grid: Dict[str, Any] = {
        "model__C": [1.0, 10.0, 50.0],
        "model__epsilon": [0.5, 1.0, 2.0],
        "model__gamma": ["scale", 0.01, 0.05],
    }

    ridge_pipe = Pipeline(
        [
            ("scaler", StandardScaler()),
            ("model", Ridge(random_state=42)),
        ]
    )
    ridge_grid: Dict[str, Any] = {
        "model__alpha": [0.01, 0.1, 1.0, 10.0, 50.0, 100.0, 500.0, 1000.0],
    }

    linear_pipe = Pipeline(
        [
            ("scaler", StandardScaler()),
            ("model", LinearRegression()),
        ]
    )
    linear_grid: Dict[str, Any] = {
        "model__fit_intercept": [True],
    }

    return [
        ("knn", "KNeighborsRegressor", "knn", knn_pipe, knn_grid),
        ("svr", "SVR (RBF)", "svr", svr_pipe, svr_grid),
        ("ridge", "Ridge", "ridge", ridge_pipe, ridge_grid),
        ("linear_regression", "LinearRegression", "linear", linear_pipe, linear_grid),
    ]


def _to_python_scalar(v: Any) -> Any:
    """JSON serileştirmesi için numpy skalerlerini Python tiplerine çevirir."""
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.floating,)):
        return float(v)
    if isinstance(v, (np.bool_,)):
        return bool(v)
    return v


def _reconstruct_eval_meta(X_ohe: pd.DataFrame, encoders: Dict[str, Any]) -> pd.DataFrame:
    """
    evaluate_predictions(...) fonksiyonunun gerektirdiği
    ['YIL', 'DONEM', 'GUN_NO', 'TIMESLOT_MIN', 'KAT'] metadata tablosunu
    doğrudan OHE öznitelik tablosundan üretir.
    """
    donem_to_id: Dict[str, int] = encoders["donem_to_id"]
    donem_ids = np.zeros(len(X_ohe), dtype=int)
    for donem_name, d_id in donem_to_id.items():
        col = f"DONEM_{donem_name}"
        if col in X_ohe.columns:
            mask = X_ohe[col].to_numpy(dtype=float) > 0.5
            donem_ids[mask] = int(d_id)

    return pd.DataFrame(
        {
            "YIL": X_ohe["YIL"].to_numpy(dtype=int),
            "DONEM": donem_ids,
            "GUN_NO": X_ohe["GUN_NO"].to_numpy(dtype=int),
            "TIMESLOT_MIN": X_ohe["TIMESLOT_MIN"].to_numpy(dtype=int),
            "KAT": X_ohe["KAT"].to_numpy(dtype=int),
        }
    )


def train_and_tune_classical(
    pipeline: Pipeline,
    param_grid: Dict[str, Any],
    X_train: pd.DataFrame,
    y_train: np.ndarray,
    cv_splitter: Any,
    groups: Optional[np.ndarray] = None,
) -> Tuple[Pipeline, Dict[str, Any], float]:
    """Verilen Pipeline ve CV stratejisiyle GridSearchCV optimizasyonu uygular."""
    search = GridSearchCV(
        estimator=clone(pipeline),
        param_grid=param_grid,
        scoring="neg_root_mean_squared_error",
        cv=cv_splitter,
        n_jobs=-1,
        refit=True,
        verbose=0,
    )
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        if groups is not None:
            search.fit(X_train, y_train, groups=groups)
        else:
            search.fit(X_train, y_train)

    best_model: Pipeline = search.best_estimator_
    best_params = {k: _to_python_scalar(v) for k, v in search.best_params_.items()}
    best_cv_rmse = float(-search.best_score_)
    return best_model, best_params, best_cv_rmse


def _build_ohe_query_for_all_rooms(
    encoders: Dict[str, Any],
    yil: int,
    donem: str,
    gun_no: int,
    timeslot_min: int,
) -> Tuple[List[str], pd.DataFrame]:
    """M Blok'taki 35 sınıf için encoders['ohe_feature_columns'] sırasıyla OHE matrisi üretir."""
    donem_to_id: Dict[str, int] = encoders["donem_to_id"]
    if donem not in donem_to_id:
        raise ValueError(f"Bilinmeyen DONEM: {donem!r}. Geçerliler: {list(donem_to_id)}")

    ohe_cols: List[str] = encoders["ohe_feature_columns"]
    rooms_meta: Dict[str, Dict[str, Any]] = encoders["rooms"]
    room_names = sorted(rooms_meta.keys())

    rows: List[Dict[str, float]] = []
    for room in room_names:
        info = rooms_meta[room]
        row = {col: 0.0 for col in ohe_cols}
        row["YIL"] = float(yil)
        row["GUN_NO"] = float(gun_no)
        row["TIMESLOT_MIN"] = float(timeslot_min)
        row["KAT"] = float(info["kat"])
        row["KAPASITE"] = float(info["kapasite"])

        donem_col = f"DONEM_{donem}"
        if donem_col in row:
            row[donem_col] = 1.0
        room_col = f"DERSLIK_{room}"
        if room_col in row:
            row[room_col] = 1.0
        rows.append(row)

    X_query = pd.DataFrame(rows, columns=ohe_cols)
    return room_names, X_query


def _knn_neighbor_std(model: Pipeline, X_query: pd.DataFrame) -> np.ndarray:
    """
    KNN Pipeline için her sorgu örneğinin k en yakın komşusunun hedef değerleri
    üzerindeki standart sapmayı (ağırlıklı veya düz) hesaplar.
    """
    if not isinstance(model, Pipeline) or "model" not in model.named_steps:
        return np.zeros(len(X_query), dtype=float)

    estimator = model.named_steps["model"]
    if not isinstance(estimator, KNeighborsRegressor):
        return np.full(len(X_query), np.nan, dtype=float)

    X_scaled = model.named_steps["scaler"].transform(X_query)
    distances, indices = estimator.kneighbors(X_scaled, return_distance=True)
    y_train_stored = np.asarray(estimator._y, dtype=float).ravel()
    neighbor_vals = y_train_stored[indices]  # shape: (n_samples, k)

    if estimator.weights == "distance":
        stds = np.empty(len(X_query), dtype=float)
        for i in range(len(X_query)):
            d = distances[i]
            vals = neighbor_vals[i]
            zero_mask = d == 0.0
            if np.any(zero_mask):
                stds[i] = float(np.std(vals[zero_mask]))
            else:
                w = 1.0 / d
                w = w / np.sum(w)
                mean_w = float(np.sum(w * vals))
                var_w = float(np.sum(w * (vals - mean_w) ** 2))
                stds[i] = float(np.sqrt(max(var_w, 0.0)))
        return stds

    return np.std(neighbor_vals, axis=1)


def generate_predicted_occupancy_json(
    model: Pipeline,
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
    M Blok'taki tüm 35 sınıf (M01..M511) için en iyi klasik model (KNN) tahminlerini
    üretir ve routing/ccrp.py ile %100 uyumlu JSON formatında döndürür / kaydeder.

    Parametreler:
      - alpha: Değişken katılım katsayısı (varsayılan 0.70, sabit değildir).
    """
    if not (0.0 <= float(alpha) <= 1.5):
        raise ValueError(f"alpha makul aralıkta [0.0, 1.5] olmalıdır, verilen: {alpha}")

    with open(encoders_path, "r", encoding="utf-8") as f:
        encoders = json.load(f)

    rooms_meta: Dict[str, Dict[str, Any]] = encoders["rooms"]

    if timestamp is None:
        hour, minute = divmod(int(timeslot_min), 60)
        timestamp = f"{int(yil):04d}-10-22T{hour:02d}:{minute:02d}:00"

    room_names, X_query = _build_ohe_query_for_all_rooms(
        encoders=encoders,
        yil=yil,
        donem=donem,
        gun_no=gun_no,
        timeslot_min=timeslot_min,
    )

    preds = np.asarray(model.predict(X_query), dtype=float)
    neighbor_stds = _knn_neighbor_std(model, X_query)

    occupancy: Dict[str, Dict[str, Any]] = {}
    for i, room in enumerate(room_names):
        info = rooms_meta[room]
        node_id = info["node_id"]  # Örn: "M01", "M101", "M511"
        kapasite = int(info["kapasite"])

        y_hat = float(preds[i])
        raw_enrolled_pred = int(np.clip(round(y_hat), 0, kapasite))
        count = int(np.clip(round(float(alpha) * raw_enrolled_pred), 0, kapasite))

        # Komşu varyansından (standart sapma) [0.50, 0.95] aralığında güven skoru
        # std=0 -> 0.95; std >= 0.50 * kapasite -> 0.50
        n_std = float(neighbor_stds[i])
        if np.isnan(n_std):
            confidence = 0.75
        else:
            norm_uncertainty = n_std / max(kapasite * 0.5, 1.0)
            confidence = float(np.clip(0.95 - 0.45 * norm_uncertainty, 0.50, 0.95))

        occupancy[node_id] = {
            "count": count,
            "raw_enrolled_pred": raw_enrolled_pred,
            "confidence": round(confidence, 4),
        }

    inner_est = model.named_steps["model"] if isinstance(model, Pipeline) else model
    model_name = type(inner_est).__name__

    payload: Dict[str, Any] = {
        "building": "M",
        "timestamp": timestamp,
        "model": model_name,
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


def _prepare_sensor_ohe_features(
    sensor_df: pd.DataFrame, encoders: Dict[str, Any]
) -> Tuple[pd.DataFrame, np.ndarray]:
    """
    Sensör CSV'sini (ham metin, Label Encoded veya zaten OHE sütunlarıyla)
    encoders['ohe_feature_columns'] formatına dönüştürür.
    """
    df = sensor_df.copy()
    if "y_sensor" not in df.columns:
        raise ValueError("Sensör CSV dosyasında 'y_sensor' sütunu bulunmalıdır.")

    ohe_cols: List[str] = encoders["ohe_feature_columns"]
    y_sensor = df["y_sensor"].to_numpy(dtype=float)

    # Eğer tüm OHE sütunları zaten varsa doğrudan kullan
    if all(c in df.columns for c in ohe_cols):
        return df[ohe_cols].astype(float), y_sensor

    if "TIMESLOT_MIN" not in df.columns and "BASLANGIC_SAATI" in df.columns:
        df["TIMESLOT_MIN"] = df["BASLANGIC_SAATI"].map(parse_time_to_minutes)

    id_to_donem: Dict[str, str] = encoders["id_to_donem"]
    id_to_derslik: Dict[str, str] = encoders["id_to_derslik"]
    node_id_to_derslik: Dict[str, str] = encoders["node_id_to_derslik"]
    rooms_meta: Dict[str, Dict[str, Any]] = encoders["rooms"]

    # DONEM metin adına çevir
    if "DONEM" not in df.columns:
        raise ValueError("Sensör CSV'sinde 'DONEM' sütunu veya OHE DONEM_* sütunları bulunmalıdır.")
    if pd.api.types.is_numeric_dtype(df["DONEM"]):
        donem_names = df["DONEM"].astype(int).astype(str).map(id_to_donem)
    else:
        donem_names = df["DONEM"].astype(str).str.strip()

    # DERSLIK metin adına çevir
    if "DERSLIK" not in df.columns:
        raise ValueError("Sensör CSV'sinde 'DERSLIK' sütunu veya OHE DERSLIK_* sütunları bulunmalıdır.")
    if pd.api.types.is_numeric_dtype(df["DERSLIK"]):
        room_names = df["DERSLIK"].astype(int).astype(str).map(id_to_derslik)
    else:
        room_names = df["DERSLIK"].astype(str).str.strip().map(
            lambda r: node_id_to_derslik.get(r, r)
        )

    if "KAT" not in df.columns:
        df["KAT"] = room_names.map(lambda r: rooms_meta[r]["kat"])
    if "KAPASITE" not in df.columns:
        df["KAPASITE"] = room_names.map(lambda r: rooms_meta[r]["kapasite"])

    for req in ("YIL", "GUN_NO", "TIMESLOT_MIN", "KAT", "KAPASITE"):
        if req not in df.columns:
            raise ValueError(f"Sensör CSV'sinde eksik öznitelik sütunu: {req}")

    rows: List[Dict[str, float]] = []
    for idx in range(len(df)):
        row = {col: 0.0 for col in ohe_cols}
        row["YIL"] = float(df["YIL"].iloc[idx])
        row["GUN_NO"] = float(df["GUN_NO"].iloc[idx])
        row["TIMESLOT_MIN"] = float(df["TIMESLOT_MIN"].iloc[idx])
        row["KAT"] = float(df["KAT"].iloc[idx])
        row["KAPASITE"] = float(df["KAPASITE"].iloc[idx])

        d_col = f"DONEM_{donem_names.iloc[idx]}"
        if d_col in row:
            row[d_col] = 1.0
        r_col = f"DERSLIK_{room_names.iloc[idx]}"
        if r_col in row:
            row[r_col] = 1.0
        rows.append(row)

    X_sensor = pd.DataFrame(rows, columns=ohe_cols)
    return X_sensor, y_sensor


def calibrate_and_retrain_with_sensors(
    model_path: Path | str,
    sensor_csv_path: Path | str,
    sensor_weight: float = 5.0,
    save_path: Optional[Path | str] = None,
    train_ohe_csv_path: Path | str = PROCESSED_DIR / "train_chronological_ohe.csv",
    encoders_path: Path | str = PROCESSED_DIR / "encoders.json",
) -> Dict[str, Any]:
    """
    Sahadan gerçek sensör verisi (y_sensor) geldiğinde sürekli kalibrasyon ve yeniden eğitim:
      (a) Mevcut modelin (KNN / SVR / Ridge / LinearRegression Pipeline) sensör verisi
          üzerindeki ön-kalibrasyon hatasını (MAE/RMSE) ölçer.
      (b) Ampirik gerçek katılım oranını (alpha_calibrated = sum(y_sensor) / sum(y_pred_prior))
          hesaplar.
      (c) Sensör kayıtlarını tarihsel OHE eğitim havuzuna ekleyip modeli yeniden eğitir:
          - KNeighborsRegressor için sensör kayıtları round(sensor_weight) kat çoğaltılır.
          - Ridge, SVR ve LinearRegression için Pipeline içinden model__sample_weight
            parametresi ile ağırlıklandırılır.
      (d) Yeniden eğitilmiş modeli joblib.dump(..., compress=3) ile kaydeder.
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
    ohe_cols: List[str] = encoders["ohe_feature_columns"]

    prior_model: Pipeline = joblib.load(model_path)
    sensor_df = pd.read_csv(sensor_csv_path, encoding="utf-8-sig")
    X_sensor, y_sensor = _prepare_sensor_ohe_features(sensor_df, encoders)

    # (a) Mevcut modelle sensör hatası ölçümü
    y_pred_prior = np.asarray(prior_model.predict(X_sensor), dtype=float)
    pre_mae = float(mean_absolute_error(y_sensor, y_pred_prior))
    pre_rmse = float(np.sqrt(mean_squared_error(y_sensor, y_pred_prior)))

    # (b) Ampirik gerçek katılım katsayısı (alpha_calibrated)
    denom = float(np.sum(np.maximum(y_pred_prior, 1e-6)))
    alpha_calibrated = float(np.clip(np.sum(y_sensor) / denom, 0.10, 1.20))

    y_pred_alpha_scaled = np.clip(
        alpha_calibrated * y_pred_prior,
        0.0,
        X_sensor["KAPASITE"].to_numpy(dtype=float),
    )
    alpha_scaled_mae = float(mean_absolute_error(y_sensor, y_pred_alpha_scaled))
    alpha_scaled_rmse = float(
        np.sqrt(mean_squared_error(y_sensor, y_pred_alpha_scaled))
    )

    # (c) Tarihsel OHE eğitim havuzunu yükle ve sensör kayıtlarını ağırlıklı ekle
    hist_df = pd.read_csv(train_ohe_csv_path, encoding="utf-8")
    X_hist = hist_df[ohe_cols].astype(float)
    y_hist = hist_df[TARGET_COL].to_numpy(dtype=float)

    retrained_model = clone(prior_model)
    inner_est = (
        retrained_model.named_steps["model"]
        if isinstance(retrained_model, Pipeline)
        else retrained_model
    )

    if isinstance(inner_est, KNeighborsRegressor):
        # KNN sample_weight desteklemediği için sensör kayıtlarını ağırlık kadar çoğalt
        repeat_k = max(1, int(round(float(sensor_weight))))
        X_sensor_rep = pd.concat([X_sensor] * repeat_k, ignore_index=True)
        y_sensor_rep = np.tile(y_sensor, repeat_k)
        X_combined = pd.concat([X_hist, X_sensor_rep], ignore_index=True)
        y_combined = np.concatenate([y_hist, y_sensor_rep])
        weighting_mode = f"row_replication (x{repeat_k})"
        retrained_model.fit(X_combined, y_combined)
    else:
        # Ridge, SVR, LinearRegression -> sample_weight desteği
        X_combined = pd.concat([X_hist, X_sensor], ignore_index=True)
        y_combined = np.concatenate([y_hist, y_sensor])
        sample_weights = np.concatenate(
            [
                np.ones(len(X_hist), dtype=float),
                np.full(len(X_sensor), float(sensor_weight), dtype=float),
            ]
        )
        weighting_mode = f"sample_weight ({float(sensor_weight)})"
        if isinstance(retrained_model, Pipeline):
            retrained_model.fit(X_combined, y_combined, model__sample_weight=sample_weights)
        else:
            retrained_model.fit(X_combined, y_combined, sample_weight=sample_weights)

    save_path.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(retrained_model, save_path, compress=3)

    y_pred_post = np.asarray(retrained_model.predict(X_sensor), dtype=float)
    post_mae = float(mean_absolute_error(y_sensor, y_pred_post))
    post_rmse = float(np.sqrt(mean_squared_error(y_sensor, y_pred_post)))

    return {
        "timestamp": datetime.now().isoformat(timespec="seconds"),
        "model": type(inner_est).__name__,
        "weighting_mode": weighting_mode,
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
    }


def plot_actual_vs_predicted(
    plot_data: Dict[str, Dict[str, Any]],
    out_path: Path,
) -> None:
    """4 klasik model x 2 ayrım (4x2) Actual vs. Predicted grafiğini çizer."""
    model_order = [
        ("knn", "KNeighborsRegressor", "#2563eb", "#059669"),
        ("svr", "SVR (RBF)", "#7c3aed", "#d97706"),
        ("ridge", "Ridge", "#0891b2", "#ea580c"),
        ("linear_regression", "LinearRegression", "#4f46e5", "#b91c1c"),
    ]

    fig, axes = plt.subplots(4, 2, figsize=(13.5, 19.0), dpi=150)

    for row_idx, (m_key, m_label, color_rand, color_chrono) in enumerate(model_order):
        panels = [
            (
                axes[row_idx, 0],
                plot_data[m_key]["random_80_20"],
                f"{m_label} — Random 80/20 Split",
                color_rand,
            ),
            (
                axes[row_idx, 1],
                plot_data[m_key]["chronological_2024"],
                f"{m_label} — Chronological (2019–2023 → 2024)",
                color_chrono,
            ),
        ]

        for ax, res, title, color in panels:
            y_t = res["y_true"]
            y_p = res["y_pred"]
            m = res["metrics"]
            max_val = max(float(np.max(y_t)), float(np.max(y_p)), 105.0)
            min_val = min(0.0, float(np.min(y_p)) - 2.0)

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
            ax.set_title(title, fontsize=11, fontweight="bold")
            ax.set_xlabel("Actual OGRENCI_MODEL", fontsize=9.5)
            ax.set_ylabel("Predicted OGRENCI_MODEL", fontsize=9.5)
            ax.set_xlim(0, max_val + 3)
            ax.set_ylim(min_val, max_val + 3)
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
                0.04,
                0.96,
                text,
                transform=ax.transAxes,
                fontsize=8.5,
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
        "Model 3: Classical Regression Family (KNN, SVR, Ridge, Linear) — Actual vs. Predicted Occupancy",
        fontsize=13.5,
        fontweight="bold",
        y=0.992,
    )
    plt.tight_layout(rect=[0, 0, 1, 0.98])
    fig.savefig(out_path, dpi=150)
    plt.close(fig)


def _build_comparison_summary(
    classical_metrics: Dict[str, Dict[str, Any]],
    baselines: Dict[str, Any],
    rf_metrics: Optional[Dict[str, Any]],
    gb_metrics: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Baselines, Model 1 (RF) ve Model 2 (GB) ile RMSE/MAE/R2 karşılaştırması üretir."""
    summary: Dict[str, Any] = {}
    for split_key in ("random_80_20", "chronological_2024"):
        cap_rmse = baselines[split_key]["room_capacity_baseline"]["room_level"]["rmse"]
        hist_rmse = baselines[split_key]["historical_mean_baseline"]["room_level"]["rmse"]

        split_comp: Dict[str, Any] = {
            "baselines": {
                "room_capacity_rmse": cap_rmse,
                "historical_mean_rmse": hist_rmse,
            },
            "classical_models": {},
        }
        if rf_metrics and split_key in rf_metrics:
            split_comp["model_1_random_forest"] = {
                "room_rmse": rf_metrics[split_key]["room_level"]["rmse"],
                "room_mae": rf_metrics[split_key]["room_level"]["mae"],
                "room_r2": rf_metrics[split_key]["room_level"]["r2"],
            }
        if gb_metrics and "models" in gb_metrics:
            split_comp["model_2_gradient_boosting"] = {
                mk: {
                    "room_rmse": gb_metrics["models"][mk][split_key]["room_level"]["rmse"],
                    "room_mae": gb_metrics["models"][mk][split_key]["room_level"]["mae"],
                    "room_r2": gb_metrics["models"][mk][split_key]["room_level"]["r2"],
                }
                for mk in ("xgboost", "lightgbm")
                if mk in gb_metrics["models"]
            }

        for m_key, m_splits in classical_metrics.items():
            rl = m_splits[split_key]["room_level"]
            split_comp["classical_models"][m_key] = {
                "room_rmse": rl["rmse"],
                "room_mae": rl["mae"],
                "room_r2": rl["r2"],
                "vs_room_capacity_rmse_delta": round(rl["rmse"] - cap_rmse, 4),
                "vs_historical_mean_rmse_delta": round(rl["rmse"] - hist_rmse, 4),
            }

        summary[split_key] = split_comp
    return summary


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    # 1. One-Hot Encoded veri setlerini ve encoders.json dosyasını oku
    with open(PROCESSED_DIR / "encoders.json", "r", encoding="utf-8") as f:
        encoders = json.load(f)
    ohe_cols: List[str] = encoders["ohe_feature_columns"]

    X_train_rand = pd.read_csv(PROCESSED_DIR / "X_train_random_80_20_ohe.csv")[ohe_cols]
    X_test_rand = pd.read_csv(PROCESSED_DIR / "X_test_random_80_20_ohe.csv")[ohe_cols]
    y_train_rand = pd.read_csv(PROCESSED_DIR / "y_train_random_80_20_ohe.csv")[TARGET_COL].to_numpy(dtype=float)
    y_test_rand = pd.read_csv(PROCESSED_DIR / "y_test_random_80_20_ohe.csv")[TARGET_COL].to_numpy(dtype=float)

    X_train_chrono = pd.read_csv(PROCESSED_DIR / "X_train_chronological_ohe.csv")[ohe_cols]
    X_test_chrono = pd.read_csv(PROCESSED_DIR / "X_test_chronological_ohe.csv")[ohe_cols]
    y_train_chrono = pd.read_csv(PROCESSED_DIR / "y_train_chronological_ohe.csv")[TARGET_COL].to_numpy(dtype=float)
    y_test_chrono = pd.read_csv(PROCESSED_DIR / "y_test_chronological_ohe.csv")[TARGET_COL].to_numpy(dtype=float)

    meta_test_rand = _reconstruct_eval_meta(X_test_rand, encoders)
    meta_test_chrono = _reconstruct_eval_meta(X_test_chrono, encoders)

    with open(PROCESSED_DIR / "baselines_metrics.json", "r", encoding="utf-8") as f:
        baselines = json.load(f)

    rf_metrics = None
    if RF_METRICS_PATH.exists():
        with open(RF_METRICS_PATH, "r", encoding="utf-8") as f:
            rf_metrics = json.load(f)

    gb_metrics = None
    if GB_METRICS_PATH.exists():
        with open(GB_METRICS_PATH, "r", encoding="utf-8") as f:
            gb_metrics = json.load(f)

    kf = KFold(n_splits=5, shuffle=True, random_state=42)
    gkf = GroupKFold(n_splits=4)
    chrono_groups = X_train_chrono["YIL"].to_numpy()

    model_specs = build_model_specs()
    classical_metrics: Dict[str, Dict[str, Any]] = {}
    plot_data: Dict[str, Dict[str, Any]] = {}
    chrono_models: Dict[str, Pipeline] = {}

    total_steps = len(model_specs) * 2 + 2
    step = 0

    for model_key, model_label, file_prefix, pipe, param_grid in model_specs:
        classical_metrics[model_key] = {}
        plot_data[model_key] = {}

        # 2a. Random 80/20 -> 5-Fold KFold GridSearchCV
        step += 1
        print(f"[{step}/{total_steps}] {model_label} — Random 80/20 (5-Fold KFold) GridSearchCV...")
        best_rand, params_rand, cv_rmse_rand = train_and_tune_classical(
            pipeline=pipe,
            param_grid=param_grid,
            X_train=X_train_rand,
            y_train=y_train_rand,
            cv_splitter=kf,
            groups=None,
        )
        rand_path = OUTPUT_DIR / f"{file_prefix}_model_random_80_20.joblib"
        joblib.dump(best_rand, rand_path, compress=3)

        y_pred_rand = np.asarray(best_rand.predict(X_test_rand), dtype=float)
        metrics_rand = evaluate_predictions(meta_test_rand, y_test_rand, y_pred_rand)
        metrics_rand["cv_strategy"] = "KFold(n_splits=5, shuffle=True, random_state=42)"
        metrics_rand["best_cv_rmse"] = round(cv_rmse_rand, 4)
        metrics_rand["best_params"] = params_rand
        metrics_rand["model_size_mb"] = round(rand_path.stat().st_size / (1024 * 1024), 4)

        classical_metrics[model_key]["random_80_20"] = metrics_rand
        plot_data[model_key]["random_80_20"] = {
            "y_true": y_test_rand,
            "y_pred": y_pred_rand,
            "metrics": metrics_rand,
        }

        # 2b. Chronological 2019–2023 -> 2024 (YIL bazlı GroupKFold(n_splits=4))
        step += 1
        print(
            f"[{step}/{total_steps}] {model_label} — Chronological 2019–2023 -> 2024 "
            f"(YIL bazlı GroupKFold(n_splits=4)) GridSearchCV..."
        )
        best_chrono, params_chrono, cv_rmse_chrono = train_and_tune_classical(
            pipeline=pipe,
            param_grid=param_grid,
            X_train=X_train_chrono,
            y_train=y_train_chrono,
            cv_splitter=gkf,
            groups=chrono_groups,
        )
        chrono_path = OUTPUT_DIR / f"{file_prefix}_model_chronological.joblib"
        joblib.dump(best_chrono, chrono_path, compress=3)
        chrono_models[model_key] = best_chrono

        y_pred_chrono = np.asarray(best_chrono.predict(X_test_chrono), dtype=float)
        metrics_chrono = evaluate_predictions(meta_test_chrono, y_test_chrono, y_pred_chrono)
        metrics_chrono["cv_strategy"] = "GroupKFold(n_splits=4) grouped by YIL"
        metrics_chrono["best_cv_rmse"] = round(cv_rmse_chrono, 4)
        metrics_chrono["best_params"] = params_chrono
        metrics_chrono["model_size_mb"] = round(chrono_path.stat().st_size / (1024 * 1024), 4)

        classical_metrics[model_key]["chronological_2024"] = metrics_chrono
        plot_data[model_key]["chronological_2024"] = {
            "y_true": y_test_chrono,
            "y_pred": y_pred_chrono,
            "metrics": metrics_chrono,
        }

    # En iyi modelleri belirle (Room RMSE'ye göre)
    best_rand_key = min(
        classical_metrics,
        key=lambda k: classical_metrics[k]["random_80_20"]["room_level"]["rmse"],
    )
    best_chrono_key = min(
        classical_metrics,
        key=lambda k: classical_metrics[k]["chronological_2024"]["room_level"]["rmse"],
    )

    # 3. metrics.json kaydet
    comparison_summary = _build_comparison_summary(
        classical_metrics, baselines, rf_metrics, gb_metrics
    )
    all_metrics: Dict[str, Any] = {
        "model_family": "Classical Regression (KNeighborsRegressor, SVR, Ridge, LinearRegression)",
        "preprocessing": "One-Hot Encoded (43 features) + StandardScaler inside scikit-learn Pipeline",
        "ohe_feature_columns": ohe_cols,
        "target_column": TARGET_COL,
        "best_random_80_20_model": best_rand_key,
        "best_chronological_model": best_chrono_key,
        "occupancy_json_model": "knn (chronological_2024)",
        "models": classical_metrics,
        "comparison_summary": comparison_summary,
    }
    with open(OUTPUT_DIR / "metrics.json", "w", encoding="utf-8") as f:
        json.dump(all_metrics, f, ensure_ascii=False, indent=2)

    # 4. predicted_occupancy.json üret (KNN kronolojik modeli, varsayılan alpha=0.70)
    step += 1
    print(
        f"[{step}/{total_steps}] predicted_occupancy.json (KNN kronolojik model, "
        f"alpha=0.70, routing/ccrp.py uyumlu) üretiliyor..."
    )
    occ_payload = generate_predicted_occupancy_json(
        model=chrono_models["knn"],
        encoders_path=PROCESSED_DIR / "encoders.json",
        yil=2024,
        donem="Güz",
        gun_no=2,
        timeslot_min=620,  # 10:20 zirve saat örneği
        alpha=0.70,
        output_path=OUTPUT_DIR / "predicted_occupancy.json",
    )

    # 5. actual_vs_predicted.png grafiğini çiz
    step += 1
    print(f"[{step}/{total_steps}] actual_vs_predicted.png (4x2 grafik) çiziliyor...")
    plot_actual_vs_predicted(plot_data, OUTPUT_DIR / "actual_vs_predicted.png")

    # Özet yazdır
    print("\n=== Model 3: Klasik Regresyon Ailesi Sonuç Özeti ===")
    for model_key, model_label, _, _, _ in model_specs:
        for split_key, split_label in [
            ("random_80_20", "Random 80/20"),
            ("chronological_2024", "Chrono 2024"),
        ]:
            m = classical_metrics[model_key][split_key]
            rl, fl, pk = m["room_level"], m["floor_level"], m["peak_hour"]
            print(
                f"{model_label:20s} | {split_label:12s} | CV RMSE={m['best_cv_rmse']:6.2f} | "
                f"Room RMSE={rl['rmse']:6.2f}, MAE={rl['mae']:5.2f}, R2={rl['r2']:.4f}, MAPE={rl['mape']:5.2f}% | "
                f"Floor MAE={fl['mae']:6.2f}, RMSE={fl['rmse']:6.2f} | "
                f"Peak MAE={pk['mae']:5.2f}, RMSE={pk['rmse']:6.2f} | "
                f"Size={m['model_size_mb']:.3f} MB"
            )
    print(
        f"[OK] En iyi Random 80/20: {best_rand_key} | En iyi Chronological 2024: {best_chrono_key}"
    )
    print(
        f"[OK] predicted_occupancy.json -> {len(occ_payload['occupancy'])} sınıf "
        f"(model={occ_payload['model']}, alpha={occ_payload['attendance_alpha']}, "
        f"toplam tahmini kişi={sum(v['count'] for v in occ_payload['occupancy'].values())})"
    )


if __name__ == "__main__":
    main()
