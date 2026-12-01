# -*- coding: utf-8 -*-
"""
Generates `offline_occupancy_bundle.json` from the selected KNN model
(`knn_model_chronological.joblib`) for zero-server / offline React Native usage.

Covers: 3 terms (Güz, Bahar, Yaz) x 6 days (1=Mon..6=Sat) x 14 IEU lesson slots x 35 M-Block rooms.
At runtime on the phone, multiply `raw` by dynamic `alpha` (default 0.70) and clamp to [0, capacity].
"""
import json
from pathlib import Path
import joblib
import numpy as np
import pandas as pd

CLASSICAL_DIR = Path(__file__).resolve().parent
PROCESSED_DIR = CLASSICAL_DIR.parent / "processed_data"

MODEL_PATH = CLASSICAL_DIR / "knn_model_chronological.joblib"
ENCODERS_PATH = PROCESSED_DIR / "encoders.json"
OUT_JSON_PATH = CLASSICAL_DIR / "offline_occupancy_bundle.json"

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
REF_YEAR = 2026


def main():
    enc = json.loads(ENCODERS_PATH.read_text(encoding="utf-8"))
    ohe_cols = enc["ohe_feature_columns"]
    rooms = enc["rooms"]  # dict: derslik_name -> {node_id, kat, kapasite, ...}
    pipe = joblib.load(MODEL_PATH)
    scaler = pipe.named_steps["scaler"]
    knn = pipe.named_steps["model"]
    y_train = np.asarray(knn._y, dtype=float)

    # Build all query rows in one vectorized batch for speed
    meta_rows = []
    feature_rows = []

    for term in TERMS:
        for day in DAYS:
            for slot_min, slot_str in IEU_SLOTS:
                for derslik_name, rinfo in rooms.items():
                    row = {c: 0 for c in ohe_cols}
                    row["YIL"] = REF_YEAR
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
                    meta_rows.append((term, day, slot_str, rinfo["node_id"], int(rinfo["kapasite"])))

    X_df = pd.DataFrame(feature_rows, columns=ohe_cols)
    preds = pipe.predict(X_df)

    # Compute neighbor-std confidence in [0.50, 0.95]
    X_scaled = scaler.transform(X_df)
    _, indices = knn.kneighbors(X_scaled)
    neighbor_stds = np.std(y_train[indices], axis=1)

    schedule = {}
    room_capacities = {rinfo["node_id"]: int(rinfo["kapasite"]) for rinfo in rooms.values()}

    for (term, day, slot_str, node_id, cap), y_hat, std_val in zip(meta_rows, preds, neighbor_stds):
        raw_val = int(np.clip(round(float(y_hat)), 0, cap))
        conf = round(float(np.clip(1.0 - (std_val / max(cap, 1)), 0.50, 0.95)), 2)
        key = f"{term}_{day}_{slot_str}"
        if key not in schedule:
            schedule[key] = {}
        schedule[key][node_id] = {"raw": raw_val, "conf": conf}

    bundle = {
        "building": "M",
        "model": "KNeighborsRegressor (chronological_2024, Manhattan p=1, k=45)",
        "default_alpha": 0.70,
        "valid_for": "2026+ (all future academic years until retrained)",
        "usage_note": "count = Math.min(capacity, Math.max(0, Math.round(raw * alpha)))",
        "slots": [s[1] for s in IEU_SLOTS],
        "slot_minutes": [s[0] for s in IEU_SLOTS],
        "days": {"1": "Pazartesi", "2": "Salı", "3": "Çarşamba", "4": "Perşembe", "5": "Cuma", "6": "Cumartesi"},
        "terms": TERMS,
        "room_capacities": room_capacities,
        "schedule": schedule,
    }

    OUT_JSON_PATH.write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = OUT_JSON_PATH.stat().st_size / 1024.0
    print(f"Created {OUT_JSON_PATH} ({size_kb:.1f} KB, {len(schedule)} slots x {len(room_capacities)} rooms)")


if __name__ == "__main__":
    main()
