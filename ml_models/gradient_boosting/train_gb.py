"""
FENG 497 Bitirme Projesi - M Blok Sınıf Mevcudu Tahmini
Model 2: Gradient Boosting Ailesi — XGBRegressor & LGBMRegressor (train_gb.py)

Bu betik:
1. processed_data/ içindeki Label Encoded veri setlerini (train/test random_80_20 ve
   chronological) ve encoders.json dosyasını okur.
2. Hem XGBRegressor hem LGBMRegressor için:
   - Rastgele %80/%20 ayrımında 5-Fold KFold ile,
   - Kronolojik 2019–2023 -> 2024 ayrımında aşırı uyumu (overfitting) önlemek için
     YIL bazlı GroupKFold(n_splits=4) + güçlü L1/L2 regülarizasyonu (reg_alpha,
     reg_lambda, sığ max_depth) ile RandomizedSearchCV optimizasyonu yapar.
3. Modelleri joblib.dump(model, path, compress=3) ile kaydeder.
4. metrics.json içine her iki model ve her iki ayrım için Oda bazlı (MSE, RMSE, MAE,
   R2, MAPE), Kat Toplamı bazlı (floor_level MAE/RMSE) ve Zirve Saat bazlı
   (peak_hour 10:20–14:30 MAE/RMSE) metrikleri + baselines_metrics.json ve
   Model 1 (Random Forest) ile karşılaştırma özetini kaydeder.
5. Değişken katılım katsayısı (alpha, varsayılan 0.70) destekli, boosting aşamaları
   belirsizliğinden [0.50, 0.95] güven skoru hesaplayan ve GitHub reposundaki
   routing/ccrp.py ile birebir uyumlu predicted_occupancy.json dosyasını üretir.
6. Sahadan gelecek gerçek sensör verileriyle sürekli kalibrasyon ve yeniden eğitim
   için calibrate_and_retrain_with_sensors(...) fonksiyonunu sağlar.
7. actual_vs_predicted.png grafiğini (2x2: XGBoost & LightGBM x Random & Chronological)
   üretir.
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
from lightgbm import LGBMRegressor
from sklearn.base import clone
from sklearn.metrics import mean_absolute_error, mean_squared_error
from sklearn.model_selection import GroupKFold, KFold, RandomizedSearchCV
from xgboost import XGBRegressor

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
RF_METRICS_PATH = ML_MODELS_DIR / "random_forest" / "metrics.json"
OUTPUT_DIR = Path(__file__).resolve().parent

# --- Hiperparametre Arama Uzayları ---

# Rastgele %80/%20 (aynı dağılım içi interpolasyon)
XGB_PARAMS_RANDOM: Dict[str, Any] = {
    "n_estimators": [200, 350, 500, 700],
    "learning_rate": [0.03, 0.05, 0.08, 0.12],
    "max_depth": [4, 6, 8, 10],
    "min_child_weight": [1, 3, 5, 10],
    "subsample": [0.75, 0.85, 1.0],
    "colsample_bytree": [0.75, 0.85, 1.0],
    "reg_alpha": [0.0, 0.1, 0.5, 1.0, 2.0],
    "reg_lambda": [0.5, 1.0, 3.0, 5.0, 10.0],
}

LGBM_PARAMS_RANDOM: Dict[str, Any] = {
    "n_estimators": [200, 350, 500, 700],
    "learning_rate": [0.03, 0.05, 0.08, 0.12],
    "max_depth": [4, 6, 8, 10, -1],
    "num_leaves": [15, 31, 63, 95],
    "min_child_samples": [5, 10, 20, 35],
    "subsample": [0.75, 0.85, 1.0],
    "colsample_bytree": [0.75, 0.85, 1.0],
    "reg_alpha": [0.0, 0.1, 0.5, 1.0, 2.0],
    "reg_lambda": [0.5, 1.0, 3.0, 5.0, 10.0],
}

# Kronolojik 2019–2023 -> 2024 (yıllar arası aşırı uyumu önlemek için sığ ağaçlar + güçlü L1/L2)
XGB_PARAMS_CHRONO: Dict[str, Any] = {
    "n_estimators": [100, 200, 300, 450],
    "learning_rate": [0.015, 0.03, 0.05, 0.08],
    "max_depth": [2, 3, 4, 5],
    "min_child_weight": [5, 10, 20, 35],
    "subsample": [0.65, 0.80, 0.90],
    "colsample_bytree": [0.60, 0.75, 0.90],
    "reg_alpha": [0.5, 1.0, 2.5, 5.0, 10.0],
    "reg_lambda": [2.0, 5.0, 10.0, 25.0, 50.0],
}

LGBM_PARAMS_CHRONO: Dict[str, Any] = {
    "n_estimators": [100, 200, 300, 450],
    "learning_rate": [0.015, 0.03, 0.05, 0.08],
    "max_depth": [2, 3, 4, 5],
    "num_leaves": [4, 7, 12, 16, 24],
    "min_child_samples": [15, 25, 40, 60],
    "subsample": [0.65, 0.80, 0.90],
    "colsample_bytree": [0.60, 0.75, 0.90],
    "reg_alpha": [0.5, 1.0, 2.5, 5.0, 10.0],
    "reg_lambda": [2.0, 5.0, 10.0, 25.0, 50.0],
}


def _to_python_scalar(v: Any) -> Any:
    """JSON serileştirmesi için numpy skalerlerini Python tiplerine çevirir."""
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.floating,)):
        return float(v)
    return v


def _extract_feature_importances(model: Any, feature_cols: List[str]) -> Dict[str, float]:
    """Öznitelik önem skorlarını normalize ederek sözlük olarak döndürür."""
    raw = np.asarray(model.feature_importances_, dtype=float)
    total = float(np.sum(raw))
    norm = raw / total if total > 0 else raw
    return {col: round(float(imp), 4) for col, imp in zip(feature_cols, norm)}


def train_and_tune_gb(
    model_type: str,
    X_train: pd.DataFrame,
    y_train: pd.Series,
    cv_splitter: Any,
    param_distributions: Dict[str, Any],
    groups: Optional[np.ndarray] = None,
    n_iter: int = 35,
    random_state: int = 42,
) -> Tuple[Any, Dict[str, Any], float]:
    """Verilen model tipi ('xgboost' | 'lightgbm') ve CV stratejisiyle RandomizedSearchCV uygular."""
    if model_type == "xgboost":
        base_est = XGBRegressor(
            objective="reg:squarederror",
            tree_method="hist",
            random_state=random_state,
            n_jobs=1,
            verbosity=0,
        )
    elif model_type == "lightgbm":
        base_est = LGBMRegressor(
            objective="regression",
            subsample_freq=1,
            random_state=random_state,
            n_jobs=1,
            verbose=-1,
        )
    else:
        raise ValueError(f"Desteklenmeyen model_type: {model_type!r}")

    search = RandomizedSearchCV(
        estimator=base_est,
        param_distributions=param_distributions,
        n_iter=n_iter,
        scoring="neg_root_mean_squared_error",
        cv=cv_splitter,
        random_state=random_state,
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

    best_model = search.best_estimator_
    best_params = {k: _to_python_scalar(v) for k, v in search.best_params_.items()}
    best_cv_rmse = float(-search.best_score_)
    return best_model, best_params, best_cv_rmse


def _boosting_stage_uncertainty(model: Any, X_query: pd.DataFrame, n_checkpoints: int = 10) -> np.ndarray:
    """
    Boosting aşamaları (ikinci yarıdaki ara iterasyonlar: %50..%100) arasındaki
    tahmin standart sapmasını hesaplayarak her sınıf için model belirsizliğini ölçer.
    Hem XGBRegressor hem LGBMRegressor desteklenir.
    """
    if isinstance(model, XGBRegressor):
        booster = model.get_booster()
        n_total = int(booster.num_boosted_rounds())
        start_iter = max(1, n_total // 2)
        checkpoints = sorted(
            {int(round(k)) for k in np.linspace(start_iter, n_total, n_checkpoints)}
        )
        stage_preds = np.array(
            [model.predict(X_query, iteration_range=(0, k)) for k in checkpoints],
            dtype=float,
        )
        return np.std(stage_preds, axis=0)

    if isinstance(model, LGBMRegressor):
        n_total = int(getattr(model, "n_estimators_", model.get_params().get("n_estimators", 100)))
        if hasattr(model, "booster_") and model.booster_ is not None:
            n_total = int(model.booster_.num_trees())
        start_iter = max(1, n_total // 2)
        checkpoints = sorted(
            {int(round(k)) for k in np.linspace(start_iter, n_total, n_checkpoints)}
        )
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            stage_preds = np.array(
                [model.predict(X_query, num_iteration=k) for k in checkpoints],
                dtype=float,
            )
        return np.std(stage_preds, axis=0)

    # Yedek: desteklenmeyen model tipi için sıfır belirsizlik
    return np.zeros(len(X_query), dtype=float)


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
    M Blok'taki tüm sınıflar (M01..M511) için Gradient Boosting (XGBoost / LightGBM)
    tahminlerini üretir ve routing/ccrp.py ile birebir uyumlu JSON formatında döndürür / kaydeder.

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

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        final_preds = np.asarray(model.predict(X_query), dtype=float)
    stage_stds = _boosting_stage_uncertainty(model, X_query, n_checkpoints=10)

    occupancy: Dict[str, Dict[str, Any]] = {}
    for i, room in enumerate(room_names):
        info = rooms_meta[room]
        node_id = info["node_id"]  # Örn: "M01", "M101", "M511"
        kapasite = int(info["kapasite"])

        y_hat = float(final_preds[i])
        stage_std = float(stage_stds[i])

        raw_enrolled_pred = int(np.clip(round(y_hat), 0, kapasite))
        count = int(np.clip(round(float(alpha) * raw_enrolled_pred), 0, kapasite))

        # Boosting aşamaları standart sapmasından [0.50, 0.95] aralığında güven skoru
        # stage_std = 0 -> 0.95; stage_std >= 0.15 * kapasite -> 0.50
        norm_uncertainty = stage_std / max(kapasite * 0.15, 1.0)
        confidence = float(np.clip(0.95 - 0.45 * norm_uncertainty, 0.50, 0.95))

        occupancy[node_id] = {
            "count": count,
            "raw_enrolled_pred": raw_enrolled_pred,
            "confidence": round(confidence, 4),
        }

    model_name = type(model).__name__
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


def _prepare_sensor_features(
    sensor_df: pd.DataFrame, encoders: Dict[str, Any]
) -> Tuple[pd.DataFrame, np.ndarray]:
    """Sensör CSV'sini (kodlanmış veya ham metin sütunlarıyla) model girdi formatına çevirir."""
    df = sensor_df.copy()
    if "y_sensor" not in df.columns:
        raise ValueError("Sensör CSV dosyasında 'y_sensor' sütunu bulunmalıdır.")

    if "TIMESLOT_MIN" not in df.columns and "BASLANGIC_SAATI" in df.columns:
        df["TIMESLOT_MIN"] = df["BASLANGIC_SAATI"].map(parse_time_to_minutes)

    donem_to_id = encoders["donem_to_id"]
    derslik_to_id = encoders["derslik_to_id"]
    node_id_to_derslik = encoders["node_id_to_derslik"]
    rooms_meta = encoders["rooms"]

    if df["DONEM"].dtype == object or str(df["DONEM"].dtype) == "str":
        df["DONEM"] = df["DONEM"].astype(str).str.strip().map(donem_to_id)

    if df["DERSLIK"].dtype == object or str(df["DERSLIK"].dtype) == "str":
        raw_rooms = df["DERSLIK"].astype(str).str.strip().map(
            lambda r: node_id_to_derslik.get(r, r)
        )
        if "KAT" not in df.columns:
            df["KAT"] = raw_rooms.map(lambda r: rooms_meta[r]["kat"])
        if "KAPASITE" not in df.columns:
            df["KAPASITE"] = raw_rooms.map(lambda r: rooms_meta[r]["kapasite"])
        df["DERSLIK"] = raw_rooms.map(derslik_to_id)

    missing_cols = [c for c in FEATURE_COLS if c not in df.columns]
    if missing_cols:
        raise ValueError(f"Sensör CSV'sinde eksik öznitelik sütunları: {missing_cols}")

    X_sensor = df[FEATURE_COLS].astype(float)
    y_sensor = df["y_sensor"].to_numpy(dtype=float)
    return X_sensor, y_sensor


def calibrate_and_retrain_with_sensors(
    model_path: Path | str,
    sensor_csv_path: Path | str,
    sensor_weight: float = 5.0,
    save_path: Optional[Path | str] = None,
    train_csv_path: Path | str = PROCESSED_DIR / "train_chronological.csv",
    encoders_path: Path | str = PROCESSED_DIR / "encoders.json",
) -> Dict[str, Any]:
    """
    Sahadan gerçek sensör verisi (y_sensor) geldiğinde sürekli kalibrasyon ve yeniden eğitim:
      (a) Mevcut modelin (XGBRegressor / LGBMRegressor) sensör verisi üzerindeki
          ön-kalibrasyon hatasını (MAE/RMSE) ölçer.
      (b) Ampirik gerçek katılım oranını (alpha_calibrated = sum(y_sensor) / sum(y_pred_prior))
          hesaplar.
      (c) Sensör kayıtlarını yüksek sample_weight (varsayılan 5.0) ile tarihsel eğitim
          verisine ekleyip modeli yeniden eğitir ve compress=3 ile kaydeder.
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
    sensor_df = pd.read_csv(sensor_csv_path, encoding="utf-8-sig")
    X_sensor, y_sensor = _prepare_sensor_features(sensor_df, encoders)

    # (a) Mevcut modelle sensör hatası karşılaştırması
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        y_pred_prior = np.asarray(prior_model.predict(X_sensor), dtype=float)
    pre_mae = float(mean_absolute_error(y_sensor, y_pred_prior))
    pre_rmse = float(np.sqrt(mean_squared_error(y_sensor, y_pred_prior)))

    # (b) Ampirik gerçek katılım oranı (alpha_calibrated)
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

    # (c) Yüksek sample_weight ile sensör kayıtlarını eğitim verisine ekleyip yeniden eğit
    hist_df = pd.read_csv(train_csv_path, encoding="utf-8")
    X_hist = hist_df[FEATURE_COLS].astype(float)
    y_hist = hist_df[TARGET_COL].to_numpy(dtype=float)

    X_combined = pd.concat([X_hist, X_sensor], ignore_index=True)
    y_combined = np.concatenate([y_hist, y_sensor])
    sample_weights = np.concatenate(
        [
            np.ones(len(X_hist), dtype=float),
            np.full(len(X_sensor), float(sensor_weight), dtype=float),
        ]
    )

    retrained_model = clone(prior_model)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        retrained_model.fit(X_combined, y_combined, sample_weight=sample_weights)

    save_path.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(retrained_model, save_path, compress=3)

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        y_pred_post = np.asarray(retrained_model.predict(X_sensor), dtype=float)
    post_mae = float(mean_absolute_error(y_sensor, y_pred_post))
    post_rmse = float(np.sqrt(mean_squared_error(y_sensor, y_pred_post)))

    return {
        "timestamp": datetime.now().isoformat(timespec="seconds"),
        "model": type(prior_model).__name__,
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
    results: Dict[str, Dict[str, Any]],
    out_path: Path,
) -> None:
    """XGBRegressor ve LGBMRegressor için 2x2 Actual vs Predicted grafiği çizer."""
    fig, axes = plt.subplots(2, 2, figsize=(13.5, 10.8), dpi=150)

    panels = [
        (
            axes[0, 0],
            results["xgboost"]["random_80_20"],
            "XGBRegressor — Random 80/20 Split",
            "#2563eb",
        ),
        (
            axes[0, 1],
            results["xgboost"]["chronological_2024"],
            "XGBRegressor — Chronological (2019–2023 → 2024)",
            "#059669",
        ),
        (
            axes[1, 0],
            results["lightgbm"]["random_80_20"],
            "LGBMRegressor — Random 80/20 Split",
            "#7c3aed",
        ),
        (
            axes[1, 1],
            results["lightgbm"]["chronological_2024"],
            "LGBMRegressor — Chronological (2019–2023 → 2024)",
            "#d97706",
        ),
    ]

    for ax, res, title, color in panels:
        y_t = res["y_true"]
        y_p = res["y_pred"]
        m = res["metrics"]
        max_val = max(float(np.max(y_t)), float(np.max(y_p)), 105.0)

        ax.scatter(
            y_t,
            y_p,
            alpha=0.35,
            s=18,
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
        ax.set_title(title, fontsize=11.5, fontweight="bold")
        ax.set_xlabel("Actual OGRENCI_MODEL", fontsize=10)
        ax.set_ylabel("Predicted OGRENCI_MODEL", fontsize=10)
        ax.set_xlim(0, max_val + 3)
        ax.set_ylim(0, max_val + 3)
        ax.grid(True, linestyle=":", alpha=0.5)
        ax.legend(loc="lower right", fontsize=9)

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
            fontsize=8.8,
            verticalalignment="top",
            family="monospace",
            bbox=dict(
                boxstyle="round,pad=0.45",
                facecolor="white",
                alpha=0.88,
                edgecolor="#cbd5e1",
            ),
        )

    fig.suptitle(
        "Model 2: Gradient Boosting Family (XGBoost & LightGBM) — Actual vs. Predicted Occupancy",
        fontsize=13.5,
        fontweight="bold",
        y=0.985,
    )
    plt.tight_layout(rect=[0, 0, 1, 0.955])
    fig.savefig(out_path, dpi=150)
    plt.close(fig)


def _build_comparison_summary(
    gb_metrics: Dict[str, Dict[str, Any]],
    baselines: Dict[str, Any],
    rf_metrics: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Baselines ve Model 1 (Random Forest) ile RMSE/MAE/R2 karşılaştırma tablosu üretir."""
    summary: Dict[str, Any] = {}
    for split_key in ("random_80_20", "chronological_2024"):
        cap_rmse = baselines[split_key]["room_capacity_baseline"]["room_level"]["rmse"]
        hist_rmse = baselines[split_key]["historical_mean_baseline"]["room_level"]["rmse"]
        rf_rmse = (
            rf_metrics[split_key]["room_level"]["rmse"]
            if rf_metrics and split_key in rf_metrics
            else None
        )
        rf_mae = (
            rf_metrics[split_key]["room_level"]["mae"]
            if rf_metrics and split_key in rf_metrics
            else None
        )

        split_comp: Dict[str, Any] = {
            "baselines": {
                "room_capacity_rmse": cap_rmse,
                "historical_mean_rmse": hist_rmse,
            },
            "model_1_random_forest": {
                "room_rmse": rf_rmse,
                "room_mae": rf_mae,
                "room_r2": (
                    rf_metrics[split_key]["room_level"]["r2"]
                    if rf_metrics and split_key in rf_metrics
                    else None
                ),
            },
            "model_2_deltas": {},
        }

        for m_key in ("xgboost", "lightgbm"):
            m_rl = gb_metrics[m_key][split_key]["room_level"]
            entry: Dict[str, Any] = {
                "room_rmse": m_rl["rmse"],
                "room_mae": m_rl["mae"],
                "room_r2": m_rl["r2"],
                "vs_room_capacity_rmse_delta": round(m_rl["rmse"] - cap_rmse, 4),
                "vs_historical_mean_rmse_delta": round(m_rl["rmse"] - hist_rmse, 4),
            }
            if rf_rmse is not None:
                entry["vs_random_forest_rmse_delta"] = round(m_rl["rmse"] - rf_rmse, 4)
            if rf_mae is not None:
                entry["vs_random_forest_mae_delta"] = round(m_rl["mae"] - rf_mae, 4)
            split_comp["model_2_deltas"][m_key] = entry

        summary[split_key] = split_comp
    return summary


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    # 1. İşlenmiş veri setlerini yükle
    train_rand = pd.read_csv(PROCESSED_DIR / "train_random_80_20.csv")
    test_rand = pd.read_csv(PROCESSED_DIR / "test_random_80_20.csv")
    train_chrono = pd.read_csv(PROCESSED_DIR / "train_chronological.csv")
    test_chrono = pd.read_csv(PROCESSED_DIR / "test_chronological.csv")

    with open(PROCESSED_DIR / "baselines_metrics.json", "r", encoding="utf-8") as f:
        baselines = json.load(f)

    rf_metrics: Optional[Dict[str, Any]] = None
    if RF_METRICS_PATH.exists():
        with open(RF_METRICS_PATH, "r", encoding="utf-8") as f:
            rf_metrics = json.load(f)

    kf = KFold(n_splits=5, shuffle=True, random_state=42)
    gkf = GroupKFold(n_splits=4)
    chrono_groups = train_chrono["YIL"].to_numpy()

    model_specs = [
        ("xgboost", "XGBRegressor", "xgb", XGB_PARAMS_RANDOM, XGB_PARAMS_CHRONO),
        ("lightgbm", "LGBMRegressor", "lgbm", LGBM_PARAMS_RANDOM, LGBM_PARAMS_CHRONO),
    ]

    gb_metrics: Dict[str, Dict[str, Any]] = {}
    plot_data: Dict[str, Dict[str, Any]] = {}
    chrono_models: Dict[str, Any] = {}

    step = 0
    for model_key, model_label, file_prefix, params_rand_space, params_chrono_space in model_specs:
        gb_metrics[model_key] = {}
        plot_data[model_key] = {}

        # 2a. Random 80/20 -> 5-Fold KFold
        step += 1
        print(f"[{step}/6] {model_label} — Random 80/20 (5-Fold KFold) RandomizedSearchCV...")
        model_rand, best_params_rand, cv_rmse_rand = train_and_tune_gb(
            model_type=model_key,
            X_train=train_rand[FEATURE_COLS],
            y_train=train_rand[TARGET_COL],
            cv_splitter=kf,
            param_distributions=params_rand_space,
            groups=None,
            n_iter=35,
            random_state=42,
        )
        rand_path = OUTPUT_DIR / f"{file_prefix}_model_random_80_20.joblib"
        joblib.dump(model_rand, rand_path, compress=3)

        y_true_rand = test_rand[TARGET_COL].to_numpy(dtype=float)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            y_pred_rand = np.asarray(model_rand.predict(test_rand[FEATURE_COLS]), dtype=float)
        metrics_rand = evaluate_predictions(test_rand, y_true_rand, y_pred_rand)
        metrics_rand["cv_strategy"] = "KFold(n_splits=5, shuffle=True, random_state=42)"
        metrics_rand["best_cv_rmse"] = round(cv_rmse_rand, 4)
        metrics_rand["best_params"] = best_params_rand
        metrics_rand["model_size_mb"] = round(rand_path.stat().st_size / (1024 * 1024), 4)
        metrics_rand["feature_importances"] = _extract_feature_importances(model_rand, FEATURE_COLS)

        gb_metrics[model_key]["random_80_20"] = metrics_rand
        plot_data[model_key]["random_80_20"] = {
            "y_true": y_true_rand,
            "y_pred": y_pred_rand,
            "metrics": metrics_rand,
        }

        # 2b. Chronological 2019-2023 -> YIL bazlı GroupKFold(n_splits=4) + güçlü L1/L2
        step += 1
        print(
            f"[{step}/6] {model_label} — Chronological 2019–2023 -> 2024 "
            f"(YIL bazlı GroupKFold(n_splits=4) + L1/L2) RandomizedSearchCV..."
        )
        model_chrono, best_params_chrono, cv_rmse_chrono = train_and_tune_gb(
            model_type=model_key,
            X_train=train_chrono[FEATURE_COLS],
            y_train=train_chrono[TARGET_COL],
            cv_splitter=gkf,
            param_distributions=params_chrono_space,
            groups=chrono_groups,
            n_iter=35,
            random_state=42,
        )
        chrono_path = OUTPUT_DIR / f"{file_prefix}_model_chronological.joblib"
        joblib.dump(model_chrono, chrono_path, compress=3)
        chrono_models[model_key] = model_chrono

        y_true_chrono = test_chrono[TARGET_COL].to_numpy(dtype=float)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            y_pred_chrono = np.asarray(model_chrono.predict(test_chrono[FEATURE_COLS]), dtype=float)
        metrics_chrono = evaluate_predictions(test_chrono, y_true_chrono, y_pred_chrono)
        metrics_chrono["cv_strategy"] = "GroupKFold(n_splits=4) grouped by YIL"
        metrics_chrono["best_cv_rmse"] = round(cv_rmse_chrono, 4)
        metrics_chrono["best_params"] = best_params_chrono
        metrics_chrono["model_size_mb"] = round(chrono_path.stat().st_size / (1024 * 1024), 4)
        metrics_chrono["feature_importances"] = _extract_feature_importances(
            model_chrono, FEATURE_COLS
        )

        gb_metrics[model_key]["chronological_2024"] = metrics_chrono
        plot_data[model_key]["chronological_2024"] = {
            "y_true": y_true_chrono,
            "y_pred": y_pred_chrono,
            "metrics": metrics_chrono,
        }

    # En iyi kronolojik modeli seç (Room RMSE'ye göre)
    xgb_c_rmse = gb_metrics["xgboost"]["chronological_2024"]["room_level"]["rmse"]
    lgbm_c_rmse = gb_metrics["lightgbm"]["chronological_2024"]["room_level"]["rmse"]
    best_chrono_key = "xgboost" if xgb_c_rmse <= lgbm_c_rmse else "lightgbm"
    best_chrono_model = chrono_models[best_chrono_key]

    # 3. metrics.json kaydet
    comparison_summary = _build_comparison_summary(gb_metrics, baselines, rf_metrics)
    all_metrics: Dict[str, Any] = {
        "model_family": "GradientBoosting (XGBRegressor & LGBMRegressor)",
        "feature_columns": FEATURE_COLS,
        "target_column": TARGET_COL,
        "best_chronological_model": best_chrono_key,
        "models": gb_metrics,
        "comparison_summary": comparison_summary,
    }
    with open(OUTPUT_DIR / "metrics.json", "w", encoding="utf-8") as f:
        json.dump(all_metrics, f, ensure_ascii=False, indent=2)

    # 4. predicted_occupancy.json üret (en iyi kronolojik model, alpha=0.70)
    print(
        f"[5/6] predicted_occupancy.json (en iyi kronolojik model: {best_chrono_key}, "
        f"alpha=0.70, routing/ccrp.py uyumlu) üretiliyor..."
    )
    occ_payload = generate_predicted_occupancy_json(
        model=best_chrono_model,
        encoders_path=PROCESSED_DIR / "encoders.json",
        yil=2024,
        donem="Güz",
        gun_no=2,
        timeslot_min=620,  # 10:20 zirve saat örneği
        alpha=0.70,
        output_path=OUTPUT_DIR / "predicted_occupancy.json",
    )

    # 5. actual_vs_predicted.png çiz
    print("[6/6] actual_vs_predicted.png (2x2 grafik) çiziliyor...")
    plot_actual_vs_predicted(plot_data, OUTPUT_DIR / "actual_vs_predicted.png")

    # Özet yazdır
    print("\n=== Model 2: Gradient Boosting Ailesi Sonuç Özeti ===")
    for model_key, label in [("xgboost", "XGBRegressor"), ("lightgbm", "LGBMRegressor")]:
        for split_key, split_label in [
            ("random_80_20", "Random 80/20"),
            ("chronological_2024", "Chrono 2024"),
        ]:
            m = gb_metrics[model_key][split_key]
            rl, fl, pk = m["room_level"], m["floor_level"], m["peak_hour"]
            print(
                f"{label:14s} | {split_label:12s} | CV RMSE={m['best_cv_rmse']:6.2f} | "
                f"Room RMSE={rl['rmse']:6.2f}, MAE={rl['mae']:5.2f}, R2={rl['r2']:.4f}, MAPE={rl['mape']:5.2f}% | "
                f"Floor MAE={fl['mae']:6.2f}, RMSE={fl['rmse']:6.2f} | "
                f"Peak MAE={pk['mae']:5.2f}, RMSE={pk['rmse']:6.2f} | "
                f"Size={m['model_size_mb']:.3f} MB"
            )
    print(
        f"[OK] En iyi kronolojik model: {best_chrono_key} | "
        f"predicted_occupancy.json -> {len(occ_payload['occupancy'])} sınıf "
        f"(alpha={occ_payload['attendance_alpha']}, toplam tahmini kişi="
        f"{sum(v['count'] for v in occ_payload['occupancy'].values())})"
    )


if __name__ == "__main__":
    main()
