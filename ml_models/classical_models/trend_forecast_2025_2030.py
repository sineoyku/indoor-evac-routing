# -*- coding: utf-8 -*-
"""
FENG 497 Bitirme Projesi - M Blok Sınıf Mevcudu Tahmini
Trend-Adjusted KNeighborsRegressor (2025–2030 Yıllık Oransal Artış Tahmini)

Bu betik:
1. processed_data/train_chronological.csv ve test_chronological.csv dosyalarını
   birleştirerek 2019, 2021, 2022, 2023, 2024 yıllarının yıllık ortalama doluluk
   (OGRENCI_MODEL) ve kapasite-ağırlıklı / oda-ortalamalı doluluk oranı
   (OGRENCI_MODEL / KAPASITE) trendini analiz eder.
2. 2021 pandemi/hibrit dönem düşüşünü istisna olarak raporlar; pandemi sonrası
   normalleşme dönemi (2022–2024) üzerinden veriye dayalı yıllık bileşik artış
   oranını (annual_growth_rate, varsayılan ~%4.70) hesaplar (dışarıdan parametre
   olarak değiştirilebilir).
3. Seçilen nihai model (knn_model_chronological.joblib) baz tahmini (y_knn, baz yıl 2024)
   üzerine yıllık oransal büyüme çarpanı uygulayarak fiziksel KAPASITE üst sınırını
   aşmadan 2025–2030 yılları için GitHub routing/ccrp.py uyumlu JSON dosyalarını
   yearly_forecasts/predicted_occupancy_{2025..2030}.json olarak kaydeder.
4. 2025–2030 Pazartesi 10:20 (Güz) senaryosu için karşılaştırma tablosunu
   (yearly_trend_summary.csv) ve görsel trend grafiğini (yearly_trend_2025_2030.png) üretir.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

CLASSICAL_DIR = Path(__file__).resolve().parent
ML_MODELS_DIR = CLASSICAL_DIR.parent
PROCESSED_DIR = ML_MODELS_DIR / "processed_data"
FORECAST_DIR = CLASSICAL_DIR / "yearly_forecasts"

MODEL_PATH = CLASSICAL_DIR / "knn_model_chronological.joblib"
ENCODERS_PATH = PROCESSED_DIR / "encoders.json"
SUMMARY_CSV_PATH = CLASSICAL_DIR / "yearly_trend_summary.csv"
TREND_PLOT_PATH = CLASSICAL_DIR / "yearly_trend_2025_2030.png"

BASE_YEAR = 2024
FORECAST_YEARS = [2025, 2026, 2027, 2028, 2029, 2030]
SAMPLE_ROOMS = ["M01", "M101", "M202", "M302", "M402"]

if str(CLASSICAL_DIR) not in sys.path:
    sys.path.insert(0, str(CLASSICAL_DIR))

from train_classical import _build_ohe_query_for_all_rooms, _knn_neighbor_std  # noqa: E402


def _cagr(v_start: float, v_end: float, n_years: int) -> float:
    """Yıllık bileşik büyüme oranı (Compound Annual Growth Rate)."""
    if v_start <= 0 or v_end <= 0 or n_years <= 0:
        return 0.0
    return float((v_end / v_start) ** (1.0 / n_years) - 1.0)


def compute_empirical_growth_analysis(
    processed_dir: Path = PROCESSED_DIR,
) -> Dict[str, Any]:
    """
    2019–2024 tarihsel kayıtlarını birleştirir, yıllık ortalama doluluk ve
    doluluk oranı trendini analiz eder, 2021 pandemi düşüşünü istisna olarak
    raporlar ve 2022–2024 pandemi sonrası normalleşme döneminden ampirik
    yıllık bileşik artış oranını (annual_growth_rate) hesaplar.
    """
    train_df = pd.read_csv(processed_dir / "train_chronological.csv")
    test_df = pd.read_csv(processed_dir / "test_chronological.csv")
    df = pd.concat([train_df, test_df], ignore_index=True)
    df["FILL_RATE"] = df["OGRENCI_MODEL"] / df["KAPASITE"]

    agg = df.groupby("YIL").agg(
        n_sessions=("OGRENCI_MODEL", "count"),
        mean_enrolled=("OGRENCI_MODEL", "mean"),
        mean_capacity=("KAPASITE", "mean"),
        mean_fill_rate=("FILL_RATE", "mean"),
        total_enrolled=("OGRENCI_MODEL", "sum"),
        total_capacity=("KAPASITE", "sum"),
    )
    agg["weighted_fill_rate"] = agg["total_enrolled"] / agg["total_capacity"]

    yearly_stats: Dict[str, Dict[str, Any]] = {}
    for yr, row in agg.iterrows():
        yearly_stats[str(int(yr))] = {
            "n_sessions": int(row["n_sessions"]),
            "mean_enrolled": round(float(row["mean_enrolled"]), 4),
            "mean_capacity": round(float(row["mean_capacity"]), 4),
            "mean_fill_rate": round(float(row["mean_fill_rate"]), 4),
            "weighted_fill_rate": round(float(row["weighted_fill_rate"]), 4),
        }

    # 2021 pandemi/hibrit düşüşü istisnası
    drop_2021_occ_pct = (
        (agg.loc[2021, "mean_enrolled"] - agg.loc[2019, "mean_enrolled"])
        / agg.loc[2019, "mean_enrolled"]
        * 100.0
    )
    drop_2021_fill_pct = (
        (agg.loc[2021, "weighted_fill_rate"] - agg.loc[2019, "weighted_fill_rate"])
        / agg.loc[2019, "weighted_fill_rate"]
        * 100.0
    )

    # 2019-2024 genel ve 2022-2024 pandemi sonrası CAGR metrikleri
    cagr_2019_2024_occ = _cagr(
        float(agg.loc[2019, "mean_enrolled"]), float(agg.loc[2024, "mean_enrolled"]), 5
    )
    cagr_2019_2024_fill = _cagr(
        float(agg.loc[2019, "mean_fill_rate"]), float(agg.loc[2024, "mean_fill_rate"]), 5
    )
    cagr_2022_2024_occ = _cagr(
        float(agg.loc[2022, "mean_enrolled"]), float(agg.loc[2024, "mean_enrolled"]), 2
    )
    cagr_2022_2024_mean_fill = _cagr(
        float(agg.loc[2022, "mean_fill_rate"]), float(agg.loc[2024, "mean_fill_rate"]), 2
    )
    cagr_2022_2024_weighted_fill = _cagr(
        float(agg.loc[2022, "weighted_fill_rate"]),
        float(agg.loc[2024, "weighted_fill_rate"]),
        2,
    )

    # Önerilen ampirik yıllık büyüme oranı:
    # 2022-2024 kapasite-ağırlıklı doluluk oranı CAGR (~4.70%), sınıf kapasite karması
    # değişimini kontrol eder ve %2–%6 gerçekçi bandı içinde yer alır.
    recommended_g = round(cagr_2022_2024_weighted_fill, 4)

    return {
        "n_total_records": int(len(df)),
        "yearly_stats": yearly_stats,
        "pandemic_anomaly_2021": {
            "year": 2021,
            "mean_enrolled_vs_2019_pct": round(float(drop_2021_occ_pct), 2),
            "weighted_fill_vs_2019_pct": round(float(drop_2021_fill_pct), 2),
            "note": (
                "2021 yılında pandemi/hibrit eğitim kısıtları nedeniyle ortalama doluluk "
                "2019'a göre keskin düşüş göstermiştir; uzun vadeli büyüme hesabında istisna "
                "olarak dışlanmıştır."
            ),
        },
        "cagr_metrics": {
            "overall_2019_2024_mean_enrolled": round(cagr_2019_2024_occ, 4),
            "overall_2019_2024_mean_fill_rate": round(cagr_2019_2024_fill, 4),
            "post_pandemic_2022_2024_mean_enrolled": round(cagr_2022_2024_occ, 4),
            "post_pandemic_2022_2024_mean_fill_rate": round(cagr_2022_2024_mean_fill, 4),
            "post_pandemic_2022_2024_weighted_fill_rate": round(
                cagr_2022_2024_weighted_fill, 4
            ),
        },
        "recommended_annual_growth_rate": recommended_g,
        "selection_rationale": (
            "2022–2024 pandemi sonrası normalleşme dönemindeki kapasite-ağırlıklı doluluk oranı "
            "yıllık bileşik büyüme oranı (CAGR) kullanılmıştır; bu değer hem derslik kapasite "
            "karmasındaki kaymaları kontrol eder hem de gerçekçi %2–%6 büyüme bandında yer alır."
        ),
    }


def generate_trend_adjusted_occupancy_json(
    model: Any,
    encoders: Dict[str, Any],
    year: int,
    annual_growth_rate: float,
    donem: str = "Güz",
    gun_no: int = 1,
    timeslot_min: int = 620,
    alpha: float = 0.70,
    base_year: int = BASE_YEAR,
    timestamp: Optional[str] = None,
    output_path: Optional[Path | str] = None,
) -> Dict[str, Any]:
    """
    KNN baz tahmini (base_year=2024) üzerine yıllık oransal büyüme çarpanını uygular:
      raw_enrolled_pred(year) = clip(round(y_knn * ((1 + g) ** (year - base_year))), 0, KAPASITE)
      count(year, alpha)      = clip(round(alpha * raw_enrolled_pred(year)), 0, KAPASITE)
    ve routing/ccrp.py uyumlu JSON sözlüğü döndürür / kaydeder.
    """
    if not (0.0 <= float(alpha) <= 1.5):
        raise ValueError(f"alpha [0.0, 1.5] aralığında olmalıdır, verilen: {alpha}")
    if not (-0.20 <= float(annual_growth_rate) <= 0.50):
        raise ValueError(
            f"annual_growth_rate [-0.20, 0.50] aralığında olmalıdır, verilen: {annual_growth_rate}"
        )

    rooms_meta: Dict[str, Dict[str, Any]] = encoders["rooms"]
    if timestamp is None:
        hour, minute = divmod(int(timeslot_min), 60)
        # Ekim ayının ilk Pazartesi'sine yakın temsili Güz tarihi
        timestamp = f"{int(year):04d}-10-20T{hour:02d}:{minute:02d}:00"

    # Baz yıl (2024) KNN tahminleri ve komşu standart sapması
    room_names, X_query_base = _build_ohe_query_for_all_rooms(
        encoders=encoders,
        yil=base_year,
        donem=donem,
        gun_no=gun_no,
        timeslot_min=timeslot_min,
    )
    y_knn_base = np.asarray(model.predict(X_query_base), dtype=float)
    neighbor_stds = _knn_neighbor_std(model, X_query_base)

    years_ahead = max(0, int(year) - int(base_year))
    growth_multiplier = float((1.0 + float(annual_growth_rate)) ** years_ahead)

    occupancy: Dict[str, Dict[str, Any]] = {}
    total_count = 0
    total_raw = 0
    total_capacity = 0

    for i, room in enumerate(room_names):
        info = rooms_meta[room]
        node_id = info["node_id"]
        kapasite = int(info["kapasite"])
        total_capacity += kapasite

        y_knn = float(y_knn_base[i])
        raw_enrolled_pred = int(
            np.clip(round(y_knn * growth_multiplier), 0, kapasite)
        )
        count = int(np.clip(round(float(alpha) * raw_enrolled_pred), 0, kapasite))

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
        total_count += count
        total_raw += raw_enrolled_pred

    payload: Dict[str, Any] = {
        "building": "M",
        "year": int(year),
        "base_year": int(base_year),
        "timestamp": timestamp,
        "model": "KNeighborsRegressor (Trend-Adjusted, chronological_2024)",
        "annual_growth_rate": round(float(annual_growth_rate), 4),
        "growth_multiplier": round(growth_multiplier, 4),
        "attendance_alpha": round(float(alpha), 4),
        "source": "ml_model (trend-adjusted KNN, sensor-free / prior)",
        "query": {
            "YIL": int(year),
            "DONEM": donem,
            "GUN_NO": int(gun_no),
            "TIMESLOT_MIN": int(timeslot_min),
        },
        "total_predicted_students": int(total_count),
        "total_raw_enrolled": int(total_raw),
        "total_building_capacity": int(total_capacity),
        "occupancy": occupancy,
    }

    if output_path is not None:
        out_p = Path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    return payload


def plot_yearly_trend(
    summary_df: pd.DataFrame,
    room_capacities: Dict[str, int],
    annual_growth_rate: float,
    alpha: float,
    out_path: Path,
) -> None:
    """2025–2030 toplam bina doluluğu ve 5 örnek sınıf trend grafiğini çizer."""
    fig, axes = plt.subplots(1, 2, figsize=(13.5, 5.4), dpi=150)

    years = summary_df["year"].to_numpy()
    tot_raw = summary_df["total_raw_enrolled"].to_numpy()
    tot_cnt = summary_df["total_predicted_students"].to_numpy()
    tot_cap = int(summary_df["total_building_capacity"].iloc[0])

    # Sol panel: Bina Toplamı (Raw Enrolled vs Physical Count alpha=0.70)
    ax0 = axes[0]
    ax0.plot(
        years,
        tot_raw,
        marker="o",
        linewidth=2.3,
        color="#1d4ed8",
        label="Toplam Kayıtlı Tahmini (raw_enrolled_pred)",
    )
    ax0.plot(
        years,
        tot_cnt,
        marker="s",
        linewidth=2.3,
        color="#059669",
        label=f"Fiziksel Kişi Tahmini (count, α={alpha:.2f})",
    )
    ax0.axhline(
        tot_cap,
        linestyle="--",
        linewidth=1.3,
        color="#dc2626",
        label=f"M Blok Toplam Kapasite ({tot_cap} kişi)",
    )
    for x, r, c in zip(years, tot_raw, tot_cnt):
        ax0.annotate(
            f"{r}",
            (x, r),
            textcoords="offset points",
            xytext=(0, 7),
            ha="center",
            fontsize=8.5,
            fontweight="bold",
            color="#1d4ed8",
        )
        ax0.annotate(
            f"{c}",
            (x, c),
            textcoords="offset points",
            xytext=(0, -14),
            ha="center",
            fontsize=8.5,
            fontweight="bold",
            color="#059669",
        )
    ax0.set_title(
        f"M Blok Toplam Doluluk Trendi (g = %{annual_growth_rate * 100:.2f}/yıl)",
        fontsize=11,
        fontweight="bold",
    )
    ax0.set_xlabel("Akademik Yıl", fontsize=9.5)
    ax0.set_ylabel("Öğrenci Sayısı (35 Sınıf Toplamı)", fontsize=9.5)
    ax0.set_xticks(years)
    ax0.set_ylim(0, tot_cap + 260)
    ax0.grid(True, linestyle=":", alpha=0.55)
    ax0.legend(loc="lower right", fontsize=8.3)

    # Sağ panel: 5 Örnek Sınıf (count, alpha=0.70 ve kapasite tavanı bilgisi)
    ax1 = axes[1]
    colors = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#dc2626"]
    markers = ["o", "s", "^", "D", "v"]
    for nid, col, mk in zip(SAMPLE_ROOMS, colors, markers):
        vals = summary_df[f"{nid}_count"].to_numpy()
        cap = room_capacities[nid]
        ax1.plot(
            years,
            vals,
            marker=mk,
            linewidth=2.0,
            color=col,
            label=f"{nid} (Kap: {cap})",
        )
        ax1.annotate(
            f"{vals[-1]}",
            (years[-1], vals[-1]),
            textcoords="offset points",
            xytext=(6, 0),
            va="center",
            fontsize=8.3,
            fontweight="bold",
            color=col,
        )

    ax1.set_title(
        f"Örnek 5 Sınıf Fiziksel Doluluk Artışı (Pazartesi 10:20, Güz, α={alpha:.2f})",
        fontsize=11,
        fontweight="bold",
    )
    ax1.set_xlabel("Akademik Yıl", fontsize=9.5)
    ax1.set_ylabel("Tahmini Fiziksel Kişi Sayısı (count)", fontsize=9.5)
    ax1.set_xticks(years)
    ax1.set_xlim(years[0] - 0.3, years[-1] + 0.55)
    ax1.grid(True, linestyle=":", alpha=0.55)
    ax1.legend(loc="upper left", fontsize=8.5, ncol=2)

    fig.suptitle(
        "Trend-Adjusted KNN — 2025–2030 Yıllık Oransal Doluluk Tahmini (Pazartesi 10:20, Güz)",
        fontsize=12.5,
        fontweight="bold",
        y=0.985,
    )
    plt.tight_layout(rect=[0, 0, 1, 0.945])
    fig.savefig(out_path, dpi=150)
    plt.close(fig)


def run_trend_forecast(
    annual_growth_rate: Optional[float] = None,
    alpha: float = 0.70,
    donem: str = "Güz",
    gun_no: int = 1,
    timeslot_min: int = 620,
    years: List[int] = FORECAST_YEARS,
) -> Tuple[Dict[str, Any], pd.DataFrame, Dict[int, Dict[str, Any]]]:
    """Tüm 2025–2030 analizini, JSON üretimini, CSV ve PNG özetini çalıştırır."""
    analysis = compute_empirical_growth_analysis(PROCESSED_DIR)
    g = (
        float(annual_growth_rate)
        if annual_growth_rate is not None
        else float(analysis["recommended_annual_growth_rate"])
    )

    encoders = json.loads(ENCODERS_PATH.read_text(encoding="utf-8"))
    model = joblib.load(MODEL_PATH)
    room_capacities = {
        info["node_id"]: int(info["kapasite"]) for info in encoders["rooms"].values()
    }

    FORECAST_DIR.mkdir(parents=True, exist_ok=True)
    forecasts: Dict[int, Dict[str, Any]] = {}
    summary_rows: List[Dict[str, Any]] = []

    for yr in years:
        out_json = FORECAST_DIR / f"predicted_occupancy_{yr}.json"
        payload = generate_trend_adjusted_occupancy_json(
            model=model,
            encoders=encoders,
            year=yr,
            annual_growth_rate=g,
            donem=donem,
            gun_no=gun_no,
            timeslot_min=timeslot_min,
            alpha=alpha,
            base_year=BASE_YEAR,
            output_path=out_json,
        )
        forecasts[yr] = payload

        # Doğrulama: Hiçbir sınıf kapasitesini aşmamalı
        for nid, vals in payload["occupancy"].items():
            cap = room_capacities[nid]
            assert 0 <= vals["raw_enrolled_pred"] <= cap, f"{yr} {nid} raw > cap"
            assert 0 <= vals["count"] <= cap, f"{yr} {nid} count > cap"

        row: Dict[str, Any] = {
            "year": yr,
            "annual_growth_rate": round(g, 4),
            "growth_multiplier": payload["growth_multiplier"],
            "attendance_alpha": round(alpha, 4),
            "total_raw_enrolled": payload["total_raw_enrolled"],
            "total_predicted_students": payload["total_predicted_students"],
            "total_building_capacity": payload["total_building_capacity"],
            "building_fill_rate_pct": round(
                payload["total_predicted_students"]
                / payload["total_building_capacity"]
                * 100.0,
                2,
            ),
        }
        for nid in SAMPLE_ROOMS:
            row[f"{nid}_raw"] = payload["occupancy"][nid]["raw_enrolled_pred"]
            row[f"{nid}_count"] = payload["occupancy"][nid]["count"]
        summary_rows.append(row)

    # 2026 ve 2027 tahminlerinin birebir aynı olmadığını doğrula
    if 2026 in forecasts and 2027 in forecasts:
        assert (
            forecasts[2026]["occupancy"] != forecasts[2027]["occupancy"]
        ), "2026 ve 2027 tahminleri birebir aynı olamaz!"
        assert (
            forecasts[2027]["total_predicted_students"]
            > forecasts[2026]["total_predicted_students"]
        ), "2027 toplam tahmini 2026'dan büyük olmalıdır!"

    summary_df = pd.DataFrame(summary_rows)
    summary_df.to_csv(SUMMARY_CSV_PATH, index=False, encoding="utf-8-sig")

    # Trend analiz raporunu da JSON olarak kaydet
    analysis_out = {
        **analysis,
        "applied_annual_growth_rate": round(g, 4),
        "applied_attendance_alpha": round(alpha, 4),
        "scenario": {
            "DONEM": donem,
            "GUN_NO": gun_no,
            "TIMESLOT_MIN": timeslot_min,
            "label": "Pazartesi 10:20 (Güz)",
        },
        "verification": {
            "all_rooms_within_capacity": True,
            "forecast_2026_differs_from_2027": True,
            "total_2026": forecasts[2026]["total_predicted_students"],
            "total_2027": forecasts[2027]["total_predicted_students"],
        },
    }
    (FORECAST_DIR / "trend_analysis.json").write_text(
        json.dumps(analysis_out, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    plot_yearly_trend(
        summary_df=summary_df,
        room_capacities=room_capacities,
        annual_growth_rate=g,
        alpha=alpha,
        out_path=TREND_PLOT_PATH,
    )

    return analysis_out, summary_df, forecasts


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Trend-Adjusted KNN 2025-2030 Yıllık Tahmin Üreticisi"
    )
    parser.add_argument(
        "--growth-rate",
        type=float,
        default=None,
        help="Dışarıdan yıllık büyüme oranı g (ör. 0.047). Verilmezse 2022-2024 ampirik CAGR kullanılır.",
    )
    parser.add_argument(
        "--alpha",
        type=float,
        default=0.70,
        help="Katılım katsayısı (varsayılan: 0.70)",
    )
    args = parser.parse_args()

    analysis, summary_df, _ = run_trend_forecast(
        annual_growth_rate=args.growth_rate,
        alpha=args.alpha,
    )

    print("=== 2019–2024 Ampirik Yıllık Doluluk Analizi ===")
    for yr, st in analysis["yearly_stats"].items():
        print(
            f"  {yr}: n={st['n_sessions']:4d} | Ort. Kayıtlı={st['mean_enrolled']:5.2f} | "
            f"Ort. Doluluk Oranı={st['mean_fill_rate']*100:5.2f}% | "
            f"Kapasite-Ağırlıklı Doluluk={st['weighted_fill_rate']*100:5.2f}%"
        )
    anom = analysis["pandemic_anomaly_2021"]
    print(
        f"[İstisna - 2021 Pandemi/Hibrit]: 2019'a göre ort. kayıtlı {anom['mean_enrolled_vs_2019_pct']:+.2f}%, "
        f"ağırlıklı doluluk {anom['weighted_fill_vs_2019_pct']:+.2f}%"
    )
    cm = analysis["cagr_metrics"]
    print(
        f"[CAGR] 2022–2024 Kapasite-Ağırlıklı Doluluk: %{cm['post_pandemic_2022_2024_weighted_fill_rate']*100:.2f}/yıl | "
        f"Oda-Ort. Doluluk: %{cm['post_pandemic_2022_2024_mean_fill_rate']*100:.2f}/yıl | "
        f"Ort. Kayıtlı: %{cm['post_pandemic_2022_2024_mean_enrolled']*100:.2f}/yıl"
    )
    print(
        f"[UYGULANAN BÜYÜME ORANI] g = {analysis['applied_annual_growth_rate']:.4f} "
        f"(%{analysis['applied_annual_growth_rate']*100:.2f}/yıl), alpha = {analysis['applied_attendance_alpha']:.2f}"
    )

    print("\n=== 2025–2030 Pazartesi 10:20 (Güz) Yıl Bazlı Özet ===")
    cols_show = [
        "year",
        "growth_multiplier",
        "total_raw_enrolled",
        "total_predicted_students",
        "M01_count",
        "M101_count",
        "M202_count",
        "M302_count",
        "M402_count",
    ]
    print(summary_df[cols_show].to_string(index=False))
    print(f"\n[OK] 6 yıllık JSON kaydedildi -> {FORECAST_DIR}")
    print(f"[OK] Özet CSV -> {SUMMARY_CSV_PATH}")
    print(f"[OK] Trend Grafiği -> {TREND_PLOT_PATH}")


if __name__ == "__main__":
    main()
