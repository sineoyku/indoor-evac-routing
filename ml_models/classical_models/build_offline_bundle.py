# -*- coding: utf-8 -*-
"""
Generates `offline_occupancy_bundle.json` from the selected KNN model
(`knn_model_chronological.joblib`) for zero-server / offline React Native usage,
now upgraded with Trend-Adjusted Annual Growth (base_year=2024, supported_years=2025..2030).

Covers: 3 terms (Güz, Bahar, Yaz) x 6 days (1=Mon..6=Sat) x 14 IEU lesson slots x 35 M-Block rooms.
At runtime on the phone (`getOfflineOccupancy(term, day, slot, year, alpha)`):
  rawYear = Math.min(cap, Math.max(0, Math.round(raw * Math.pow(1 + annual_growth_rate, Math.max(0, year - base_year)))))
  count   = Math.min(cap, Math.max(0, Math.round(rawYear * alpha)))
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, Optional

import joblib
import numpy as np
import pandas as pd

CLASSICAL_DIR = Path(__file__).resolve().parent
PROCESSED_DIR = CLASSICAL_DIR.parent / "processed_data"

MODEL_PATH = CLASSICAL_DIR / "knn_model_chronological.joblib"
ENCODERS_PATH = PROCESSED_DIR / "encoders.json"
OUT_JSON_PATH = CLASSICAL_DIR / "offline_occupancy_bundle.json"

if str(CLASSICAL_DIR) not in sys.path:
    sys.path.insert(0, str(CLASSICAL_DIR))

from trend_forecast_2025_2030 import (  # noqa: E402
    BASE_YEAR,
    FORECAST_YEARS,
    compute_empirical_growth_analysis,
)

# Official IEU 55-minute lesson schedule slots (08:30 - 20:30)
IEU_SLOTS = [
    (510, "08:30"),
    (565, "09:25"),
    (620, "10:20"),
    (675, "11:15"),
    (730, "12:10"),
    (785, "13:05"),
    (840, "14:00"),
    (895, "14:55"),
    (950, "15:50"),
    (1005, "16:45"),
    (1060, "17:40"),
    (1115, "18:35"),
    (1170, "19:30"),
    (1230, "20:30"),
]
TERMS = ["Güz", "Bahar", "Yaz"]
DAYS = [1, 2, 3, 4, 5, 6]  # 1=Pazartesi .. 6=Cumartesi
DEFAULT_ALPHA = 0.70


def get_offline_occupancy(
    bundle: Dict[str, Any],
    term: str,
    day: int,
    slot: str,
    year: int = 2026,
    alpha: float = DEFAULT_ALPHA,
) -> Dict[str, Dict[str, Any]]:
    """
    Mobil uygulamadaki `getOfflineOccupancy(term, day, slot, year, alpha)` çağrısının
    birebir Python referans gerçeklemesi.
    """
    key = f"{term}_{int(day)}_{slot}"
    if key not in bundle["schedule"]:
        raise KeyError(f"Slot bulunamadı: {key}")

    base_year = int(bundle["base_year"])
    g = float(bundle["annual_growth_rate"])
    years_ahead = max(0, int(year) - base_year)
    mult = (1.0 + g) ** years_ahead
    caps = bundle["room_capacities"]

    result: Dict[str, Dict[str, Any]] = {}
    for node_id, entry in bundle["schedule"][key].items():
        cap = int(caps[node_id])
        raw_year = int(min(cap, max(0, round(float(entry["raw"]) * mult))))
        count = int(min(cap, max(0, round(raw_year * float(alpha)))))
        result[node_id] = {
            "count": count,
            "raw_enrolled_pred": raw_year,
            "confidence": float(entry["conf"]),
        }
    return result


def build_bundle(annual_growth_rate: Optional[float] = None) -> Dict[str, Any]:
    if annual_growth_rate is None:
        analysis = compute_empirical_growth_analysis(PROCESSED_DIR)
        g = float(analysis["recommended_annual_growth_rate"])
    else:
        g = float(annual_growth_rate)

    enc = json.loads(ENCODERS_PATH.read_text(encoding="utf-8"))
    ohe_cols = enc["ohe_feature_columns"]
    rooms = enc["rooms"]  # dict: derslik_name -> {node_id, kat, kapasite, ...}
    pipe = joblib.load(MODEL_PATH)
    scaler = pipe.named_steps["scaler"]
    knn = pipe.named_steps["model"]
    y_train = np.asarray(knn._y, dtype=float)

    # Build all query rows at BASE_YEAR (2024) in one vectorized batch
    meta_rows = []
    feature_rows = []

    for term in TERMS:
        for day in DAYS:
            for slot_min, slot_str in IEU_SLOTS:
                for derslik_name, rinfo in rooms.items():
                    row = {c: 0 for c in ohe_cols}
                    row["YIL"] = BASE_YEAR
                    row["GUN_NO"] = day
                    row["TIMESLOT_MIN"] = slot_min
                    row["KAT"] = int(rinfo["kat"])
                    row["KAPASITE"] = int(rinfo["kapasite"])
                    donem_col = f"DONEM_{term}"
                    if donem_col in row:
                        row[donem_col] = 1
                    derslik_col = f"DERSLIK_{derslik_name}"
                    if derslik_col in row:
                        row[derslik_col] = 1
                    feature_rows.append(row)
                    meta_rows.append(
                        (term, day, slot_str, rinfo["node_id"], int(rinfo["kapasite"]))
                    )

    X_df = pd.DataFrame(feature_rows, columns=ohe_cols)
    preds = pipe.predict(X_df)

    # Compute neighbor-std confidence in [0.50, 0.95] (consistent with train_classical.py)
    X_scaled = scaler.transform(X_df)
    _, indices = knn.kneighbors(X_scaled)
    neighbor_stds = np.std(y_train[indices], axis=1)

    schedule: Dict[str, Dict[str, Dict[str, Any]]] = {}
    room_capacities = {
        rinfo["node_id"]: int(rinfo["kapasite"]) for rinfo in rooms.values()
    }
    total_building_capacity = int(sum(room_capacities.values()))

    for (term, day, slot_str, node_id, cap), y_hat, std_val in zip(
        meta_rows, preds, neighbor_stds
    ):
        raw_val = int(np.clip(round(float(y_hat)), 0, cap))
        norm_unc = float(std_val) / max(cap * 0.5, 1.0)
        conf = round(float(np.clip(0.95 - 0.45 * norm_unc, 0.50, 0.95)), 2)
        key = f"{term}_{day}_{slot_str}"
        if key not in schedule:
            schedule[key] = {}
        schedule[key][node_id] = {"raw": raw_val, "conf": conf}

    # Önceden hesaplanmış yıllık bina toplam özetleri (2025-2030, Pazartesi 10:20 Güz referans + Güz zirve ortalama)
    peak_slots = ["10:20", "11:15", "12:10", "13:05", "14:00"]
    yearly_summaries: Dict[str, Dict[str, Any]] = {}
    temp_bundle = {
        "base_year": BASE_YEAR,
        "annual_growth_rate": round(g, 4),
        "room_capacities": room_capacities,
        "schedule": schedule,
    }
    for yr in FORECAST_YEARS:
        mult = (1.0 + g) ** max(0, yr - BASE_YEAR)
        mon_1020 = get_offline_occupancy(
            temp_bundle, "Güz", 1, "10:20", year=yr, alpha=DEFAULT_ALPHA
        )
        mon_raw = sum(v["raw_enrolled_pred"] for v in mon_1020.values())
        mon_cnt = sum(v["count"] for v in mon_1020.values())

        # Güz dönemi hafta içi (1..5) zirve saat (10:20-14:00) ortalama bina toplamı
        peak_totals = []
        for d in (1, 2, 3, 4, 5):
            for sl in peak_slots:
                occ_sl = get_offline_occupancy(
                    temp_bundle, "Güz", d, sl, year=yr, alpha=DEFAULT_ALPHA
                )
                peak_totals.append(sum(v["count"] for v in occ_sl.values()))

        yearly_summaries[str(yr)] = {
            "growth_multiplier": round(mult, 4),
            "mon_1020_guz_raw_enrolled": int(mon_raw),
            "mon_1020_guz_count_alpha_070": int(mon_cnt),
            "mon_1020_guz_fill_rate_pct": round(
                mon_cnt / total_building_capacity * 100.0, 2
            ),
            "guz_peak_avg_count_alpha_070": int(round(float(np.mean(peak_totals)))),
        }

    bundle: Dict[str, Any] = {
        "building": "M",
        "model": "KNeighborsRegressor (Trend-Adjusted, chronological_2024, Manhattan p=1, k=45)",
        "base_year": BASE_YEAR,
        "annual_growth_rate": round(g, 4),
        "supported_years": FORECAST_YEARS,
        "default_alpha": DEFAULT_ALPHA,
        "valid_for": "2025-2030 (trend-adjusted via annual_growth_rate from base_year=2024)",
        "usage_note": (
            "rawYear = Math.min(cap, Math.max(0, Math.round(raw * Math.pow(1 + annual_growth_rate, "
            "Math.max(0, year - base_year))))); count = Math.min(cap, Math.max(0, Math.round(rawYear * alpha)))"
        ),
        "total_building_capacity": total_building_capacity,
        "yearly_building_summaries": yearly_summaries,
        "slots": [s[1] for s in IEU_SLOTS],
        "slot_minutes": [s[0] for s in IEU_SLOTS],
        "days": {
            "1": "Pazartesi",
            "2": "Salı",
            "3": "Çarşamba",
            "4": "Perşembe",
            "5": "Cuma",
            "6": "Cumartesi",
        },
        "terms": TERMS,
        "room_capacities": room_capacities,
        "schedule": schedule,
    }

    OUT_JSON_PATH.write_text(
        json.dumps(bundle, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    size_kb = OUT_JSON_PATH.stat().st_size / 1024.0
    print(
        f"Created {OUT_JSON_PATH} ({size_kb:.1f} KB, {len(schedule)} slots x "
        f"{len(room_capacities)} rooms, base_year={BASE_YEAR}, g={g:.4f})"
    )
    return bundle


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Trend-Adjusted Offline Occupancy Bundle Üreticisi"
    )
    parser.add_argument(
        "--growth-rate",
        type=float,
        default=None,
        help="Dışarıdan yıllık büyüme oranı g (ör. 0.047). Verilmezse ampirik CAGR kullanılır.",
    )
    args = parser.parse_args()
    build_bundle(annual_growth_rate=args.growth_rate)


if __name__ == "__main__":
    main()
