"""
FENG 497 Bitirme Projesi - M Blok Sınıf Mevcudu Tahmini
Model 1: Random Forest Regressor (train_rf.py)

Bu betik:
1. Rastgele %80/%20 ayrımı için 5-Fold KFold ve Kronolojik (2019-2023 / 2024) ayrımı
   için YIL bazlı GroupKFold(n_splits=4) ile RandomizedSearchCV hiperparametre
   optimizasyonu uygular.
2. En iyi modelleri GitHub boyut limitine uygun biçimde joblib.dump(..., compress=3)
   ile kaydeder.
3. Oda bazlı (MSE, RMSE, MAE, R2, MAPE), Kat Toplamı bazlı (floor_level MAE/RMSE)
   ve Zirve Saat (10:20-14:30) bazlı (peak_hour MAE/RMSE) değerlendirme metriklerini
   ml_models/random_forest/metrics.json içine kaydeder.
4. Değişken katılım katsayısı (alpha, varsayılan 0.70) destekli ve GitHub reposundaki
   routing/ccrp.py ile %100 uyumlu predicted_occupancy.json dosyasını üretir.
5. Sahadan gelecek gerçek sensör verileriyle sürekli kalibrasyon ve yeniden eğitim
   için calibrate_and_retrain_with_sensors(...) fonksiyonunu sağlar.
6. actual_vs_predicted.png grafiğini üretir.
"""

from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.base import clone
from sklearn.ensemble import RandomForestRegressor
from sklearn.metrics import mean_absolute_error, mean_squared_error
from sklearn.model_selection import GroupKFold, KFold, RandomizedSearchCV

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

PARAM_DISTRIBUTIONS: Dict[str, Any] = {
    "n_estimators": [150, 250, 350, 500],
    "max_depth": [8, 12, 16, 20, 28, None],
    "min_samples_split": [2, 5, 10, 15, 20],
    "min_samples_leaf": [1, 2, 4, 6, 10],
    "max_features": ["sqrt", "log2", 0.7, 1.0],
}


def train_and_tune_rf(
    X_train: pd.DataFrame,
    y_train: pd.Series,
    cv_splitter: Any,
    groups: Optional[np.ndarray] = None,
    n_iter: int = 28,
    random_state: int = 42,
) -> Tuple[RandomForestRegressor, Dict[str, Any], float]:
    """Verilen CV stratejisiyle RandomForestRegressor hiperparametre optimizasyonu yapar."""
    base_rf = RandomForestRegressor(random_state=random_state, n_jobs=-1)
    search = RandomizedSearchCV(
        estimator=base_rf,
        param_distributions=PARAM_DISTRIBUTIONS,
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

    best_model: RandomForestRegressor = search.best_estimator_
    best_params = dict(search.best_params_)
    best_cv_rmse = float(-search.best_score_)
    return best_model, best_params, best_cv_rmse


def generate_predicted_occupancy_json(
    model: RandomForestRegressor,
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
    M Blok'taki tüm sınıflar (M01..M511) için Random Forest tahminlerini üretir ve
    routing/ccrp.py ile %100 uyumlu JSON formatında döndürür / kaydeder.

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
    X_values = X_query.to_numpy(dtype=float)

    # Ağaç bazlı tahminler -> ortalama (y_hat) ve standart sapma (tree_std)
    tree_preds = np.array([est.predict(X_values) for est in model.estimators_])
    mean_preds = tree_preds.mean(axis=0)
    std_preds = tree_preds.std(axis=0)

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
        "model": "RandomForestRegressor",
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

    # DONEM string ise kodla
    if df["DONEM"].dtype == object or str(df["DONEM"].dtype) == "str":
        df["DONEM"] = df["DONEM"].astype(str).str.strip().map(donem_to_id)

    # DERSLIK string veya düğüm ID'si ise kodla; KAT/KAPASITE eksikse encoders'dan tamamla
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
      (a) Mevcut modelin sensör verisi üzerindeki ön-kalibrasyon hatasını (MAE/RMSE) ölçer.
      (b) Ampirik gerçek katılım oranını (alpha_calibrated = sum(y_sensor) / sum(y_pred_prior))
          hesaplar.
      (c) Sensör kayıtlarını yüksek sample_weight (varsayılan 5.0) ile tarihsel eğitim
          verisine ekleyip modeli yeniden eğitir ve compress=3 ile kaydeder.
    """
    model_path = Path(model_path)
    sensor_csv_path = Path(sensor_csv_path)
    save_path = Path(save_path) if save_path is not None else model_path.with_name(
        f"{model_path.stem}_calibrated.joblib"
    )

    with open(encoders_path, "r", encoding="utf-8") as f:
        encoders = json.load(f)

    prior_model: RandomForestRegressor = joblib.load(model_path)
    sensor_df = pd.read_csv(sensor_csv_path, encoding="utf-8-sig")
    X_sensor, y_sensor = _prepare_sensor_features(sensor_df, encoders)

    # (a) Mevcut modelle sensör hatası karşılaştırması
    y_pred_prior = prior_model.predict(X_sensor)
    pre_mae = float(mean_absolute_error(y_sensor, y_pred_prior))
    pre_rmse = float(np.sqrt(mean_squared_error(y_sensor, y_pred_prior)))

    # (b) Ampirik gerçek katılım oranı (alpha_calibrated)
    denom = float(np.sum(np.maximum(y_pred_prior, 1e-6)))
    alpha_calibrated = float(np.clip(np.sum(y_sensor) / denom, 0.10, 1.20))

    y_pred_alpha_scaled = np.clip(
        alpha_calibrated * y_pred_prior, 0.0, X_sensor["KAPASITE"].to_numpy(dtype=float)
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
    retrained_model.fit(X_combined, y_combined, sample_weight=sample_weights)

    save_path.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(retrained_model, save_path, compress=3)

    y_pred_post = retrained_model.predict(X_sensor)
    post_mae = float(mean_absolute_error(y_sensor, y_pred_post))
    post_rmse = float(np.sqrt(mean_squared_error(y_sensor, y_pred_post)))

    return {
        "timestamp": datetime.now().isoformat(timespec="seconds"),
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
    y_true_rand: np.ndarray,
    y_pred_rand: np.ndarray,
    metrics_rand: Dict[str, Any],
    y_true_chrono: np.ndarray,
    y_pred_chrono: np.ndarray,
    metrics_chrono: Dict[str, Any],
    out_path: Path,
) -> None:
    """Rastgele %80/%20 ve Kronolojik 2024 test sonuçları için Actual vs Predicted grafiği çizer."""
    fig, axes = plt.subplots(1, 2, figsize=(13, 5.6), dpi=150)

    panels = [
        (
            axes[0],
            y_true_rand,
            y_pred_rand,
            metrics_rand,
            "Random 80/20 Split (Test Set)",
            "#2563eb",
        ),
        (
            axes[1],
            y_true_chrono,
            y_pred_chrono,
            metrics_chrono,
            "Chronological Split (2019–2023 → 2024 Test)",
            "#059669",
        ),
    ]

    for ax, y_t, y_p, m, title, color in panels:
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
            bbox=dict(boxstyle="round,pad=0.45", facecolor="white", alpha=0.88, edgecolor="#cbd5e1"),
        )

    fig.suptitle(
        "Model 1: Random Forest Regressor — Actual vs. Predicted Classroom Occupancy",
        fontsize=13,
        fontweight="bold",
        y=0.98,
    )
    plt.tight_layout(rect=[0, 0, 1, 0.94])
    fig.savefig(out_path, dpi=150)
    plt.close(fig)


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    # 1. İşlenmiş veri setlerini yükle
    train_rand = pd.read_csv(PROCESSED_DIR / "train_random_80_20.csv")
    test_rand = pd.read_csv(PROCESSED_DIR / "test_random_80_20.csv")
    train_chrono = pd.read_csv(PROCESSED_DIR / "train_chronological.csv")
    test_chrono = pd.read_csv(PROCESSED_DIR / "test_chronological.csv")

    with open(PROCESSED_DIR / "baselines_metrics.json", "r", encoding="utf-8") as f:
        baselines = json.load(f)

    # 2a. Random 80/20 -> 5-Fold KFold
    print("[1/4] Random 80/20 ayrımı için 5-Fold KFold RandomizedSearchCV başlatılıyor...")
    kf = KFold(n_splits=5, shuffle=True, random_state=42)
    rf_rand, params_rand, cv_rmse_rand = train_and_tune_rf(
        train_rand[FEATURE_COLS],
        train_rand[TARGET_COL],
        cv_splitter=kf,
        n_iter=28,
        random_state=42,
    )
    rand_model_path = OUTPUT_DIR / "rf_model_random_80_20.joblib"
    joblib.dump(rf_rand, rand_model_path, compress=3)

    y_pred_rand = rf_rand.predict(test_rand[FEATURE_COLS])
    metrics_rand = evaluate_predictions(
        test_rand, test_rand[TARGET_COL].to_numpy(dtype=float), y_pred_rand
    )
    metrics_rand["cv_strategy"] = "KFold(n_splits=5, shuffle=True, random_state=42)"
    metrics_rand["best_cv_rmse"] = round(cv_rmse_rand, 4)
    metrics_rand["best_params"] = params_rand
    metrics_rand["model_size_mb"] = round(
        rand_model_path.stat().st_size / (1024 * 1024), 3
    )
    metrics_rand["feature_importances"] = {
        col: round(float(imp), 4)
        for col, imp in zip(FEATURE_COLS, rf_rand.feature_importances_)
    }

    # 2b. Chronological 2019-2023 -> YIL bazlı GroupKFold(n_splits=4)
    print("[2/4] Kronolojik (2019-2023) ayrımı için YIL bazlı GroupKFold(n_splits=4) RandomizedSearchCV başlatılıyor...")
    gkf = GroupKFold(n_splits=4)
    rf_chrono, params_chrono, cv_rmse_chrono = train_and_tune_rf(
        train_chrono[FEATURE_COLS],
        train_chrono[TARGET_COL],
        cv_splitter=gkf,
        groups=train_chrono["YIL"].to_numpy(),
        n_iter=28,
        random_state=42,
    )
    chrono_model_path = OUTPUT_DIR / "rf_model_chronological.joblib"
    joblib.dump(rf_chrono, chrono_model_path, compress=3)

    y_pred_chrono = rf_chrono.predict(test_chrono[FEATURE_COLS])
    metrics_chrono = evaluate_predictions(
        test_chrono, test_chrono[TARGET_COL].to_numpy(dtype=float), y_pred_chrono
    )
    metrics_chrono["cv_strategy"] = "GroupKFold(n_splits=4) grouped by YIL"
    metrics_chrono["best_cv_rmse"] = round(cv_rmse_chrono, 4)
    metrics_chrono["best_params"] = params_chrono
    metrics_chrono["model_size_mb"] = round(
        chrono_model_path.stat().st_size / (1024 * 1024), 3
    )
    metrics_chrono["feature_importances"] = {
        col: round(float(imp), 4)
        for col, imp in zip(FEATURE_COLS, rf_chrono.feature_importances_)
    }

    # 3. metrics.json kaydet
    all_metrics = {
        "model": "RandomForestRegressor",
        "feature_columns": FEATURE_COLS,
        "target_column": TARGET_COL,
        "random_80_20": metrics_rand,
        "chronological_2024": metrics_chrono,
        "baseline_comparison": {
            "random_80_20": {
                "vs_room_capacity_rmse_delta": round(
                    metrics_rand["room_level"]["rmse"]
                    - baselines["random_80_20"]["room_capacity_baseline"]["room_level"]["rmse"],
                    4,
                ),
                "vs_historical_mean_rmse_delta": round(
                    metrics_rand["room_level"]["rmse"]
                    - baselines["random_80_20"]["historical_mean_baseline"]["room_level"]["rmse"],
                    4,
                ),
            },
            "chronological_2024": {
                "vs_room_capacity_rmse_delta": round(
                    metrics_chrono["room_level"]["rmse"]
                    - baselines["chronological_2024"]["room_capacity_baseline"]["room_level"]["rmse"],
                    4,
                ),
                "vs_historical_mean_rmse_delta": round(
                    metrics_chrono["room_level"]["rmse"]
                    - baselines["chronological_2024"]["historical_mean_baseline"]["room_level"]["rmse"],
                    4,
                ),
            },
        },
    }
    with open(OUTPUT_DIR / "metrics.json", "w", encoding="utf-8") as f:
        json.dump(all_metrics, f, ensure_ascii=False, indent=2)

    # 4. predicted_occupancy.json üret (Kronolojik 2024 modelini kullanarak, varsayılan alpha=0.70)
    print("[3/4] predicted_occupancy.json (alpha=0.70, routing/ccrp.py uyumlu) üretiliyor...")
    occ_payload = generate_predicted_occupancy_json(
        model=rf_chrono,
        encoders_path=PROCESSED_DIR / "encoders.json",
        yil=2024,
        donem="Güz",
        gun_no=2,
        timeslot_min=620,  # 10:20 zirve saat örneği
        alpha=0.70,
        output_path=OUTPUT_DIR / "predicted_occupancy.json",
    )

    # 5. actual_vs_predicted.png grafiğini üret
    print("[4/4] actual_vs_predicted.png çiziliyor...")
    plot_actual_vs_predicted(
        y_true_rand=test_rand[TARGET_COL].to_numpy(dtype=float),
        y_pred_rand=y_pred_rand,
        metrics_rand=metrics_rand,
        y_true_chrono=test_chrono[TARGET_COL].to_numpy(dtype=float),
        y_pred_chrono=y_pred_chrono,
        metrics_chrono=metrics_chrono,
        out_path=OUTPUT_DIR / "actual_vs_predicted.png",
    )

    # Özet yazdır
    print("\n=== Random Forest Regressor Sonuç Özeti ===")
    for name, m in [("Random 80/20", metrics_rand), ("Chronological 2024", metrics_chrono)]:
        rl, fl, pk = m["room_level"], m["floor_level"], m["peak_hour"]
        print(
            f"{name:20s} | CV RMSE={m['best_cv_rmse']:6.2f} | "
            f"Room RMSE={rl['rmse']:6.2f}, MAE={rl['mae']:5.2f}, R2={rl['r2']:.4f}, MAPE={rl['mape']:5.2f}% | "
            f"Floor MAE={fl['mae']:6.2f}, RMSE={fl['rmse']:6.2f} | "
            f"Peak MAE={pk['mae']:5.2f}, RMSE={pk['rmse']:6.2f} | "
            f"Size={m['model_size_mb']:.2f} MB"
        )
    print(
        f"[OK] predicted_occupancy.json -> {len(occ_payload['occupancy'])} sınıf "
        f"(alpha={occ_payload['attendance_alpha']}, toplam tahmini kişi="
        f"{sum(v['count'] for v in occ_payload['occupancy'].values())})"
    )


if __name__ == "__main__":
    main()
