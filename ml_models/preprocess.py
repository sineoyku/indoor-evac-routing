"""
FENG 497 Bitirme Projesi - M Blok Sınıf Mevcudu Tahmini
Ortak Veri Ön-İşleme ve Proposal Baz Modelleri (preprocess.py)

Bu betik:
1. Data Csv klasöründeki tüm dönemlik CSV dosyalarını (utf-8-sig, ';' ayraçlı) birleştirir.
2. KAPASITE sütunundaki eksik (NaN) değerleri sıfır veri sızıntısıyla deterministik olarak
   doldurur (önce 'M blok Veri .xlsx' -> 'derslik kapasiteleri veri', yoksa mimari kat planı).
3. BASLANGIC_SAATI sütununu gece yarısından itibaren dakikaya (TIMESLOT_MIN) çevirir.
4. Hem Label Encoded (7 öznitelik) hem One-Hot Encoded (_ohe.csv) veri setlerini
   Rastgele %80/%20 (random_state=42) ve Kronolojik (2019-2023 / 2024) olarak bölüp kaydeder.
5. encoders.json dosyasını (sınıf adları, kapasite, kat, boşluksuz düğüm ID'si) kaydeder.
6. Proposal Tablo 1 baz modellerini (Room-Capacity ve Historical-Mean) hesaplayıp
   baselines_metrics.json olarak kaydeder.
"""

from __future__ import annotations

import glob
import json
import os
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import pandas as pd
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.model_selection import train_test_split

# Yollar (Tamamen ml_models içinde bağımsız çalışır)
ML_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = ML_DIR.parent
DATA_CSV_DIR = ML_DIR / "raw_data_csv" if (ML_DIR / "raw_data_csv").exists() else PROJECT_ROOT / "Data Csv"
EXCEL_PATH = DATA_CSV_DIR / "M blok Veri .xlsx"
OUTPUT_DIR = ML_DIR / "processed_data"

FEATURE_COLS = [
    "YIL",
    "DONEM",
    "GUN_NO",
    "TIMESLOT_MIN",
    "KAT",
    "DERSLIK",
    "KAPASITE",
]
TARGET_COL = "OGRENCI_MODEL"

# Mimari kat planından deterministik yedek kapasiteler (zero data leakage)
ARCHITECTURAL_PLAN_CAPACITIES: Dict[str, int] = {
    "M 104": 48,
    "M 105": 48,
    "M 501": 40,
}

# Zirve saat aralığı: 10:20 (620 dk) - 14:30 (870 dk)
PEAK_START_MIN = 10 * 60 + 20  # 620
PEAK_END_MIN = 14 * 60 + 30    # 870


def load_excel_capacities(
    xlsx_path: Path, sheet_name: str = "derslik kapasiteleri veri"
) -> Dict[str, int]:
    """
    'M blok Veri .xlsx' içindeki 'derslik kapasiteleri veri' sayfasından
    sınıf kapasitelerini okur. openpyxl yoksa Python standart kütüphanesi
    (zipfile + ElementTree) ile bağımlılıksız olarak okur.
    """
    capacities: Dict[str, int] = {}
    if not xlsx_path.exists():
        return capacities

    # Önce openpyxl varsa dene
    try:
        import openpyxl  # type: ignore

        wb = openpyxl.load_workbook(xlsx_path, read_only=True, data_only=True)
        if sheet_name in wb.sheetnames:
            ws = wb[sheet_name]
            rows = list(ws.iter_rows(values_only=True))
            for row in rows[1:]:
                if row and row[0] is not None and row[1] is not None:
                    room = str(row[0]).strip()
                    try:
                        capacities[room] = int(round(float(row[1])))
                    except (ValueError, TypeError):
                        continue
        wb.close()
        return capacities
    except ImportError:
        pass

    # Bağımlılıksız XML okuyucu
    ns = {
        "m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
        "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    }
    with zipfile.ZipFile(xlsx_path, "r") as zf:
        wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
        rels_root = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
        rel_map = {el.attrib["Id"]: el.attrib["Target"] for el in rels_root}

        target_path = None
        for sh in wb_root.findall(".//m:sheet", ns):
            if sh.attrib.get("name", "").strip().lower() == sheet_name.strip().lower():
                rid = sh.attrib[
                    "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
                ]
                target_path = "xl/" + rel_map[rid].lstrip("/")
                break

        if not target_path or target_path not in zf.namelist():
            return capacities

        shared_strings: List[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            ss_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in ss_root.findall(".//m:si", ns):
                shared_strings.append(
                    "".join(t.text or "" for t in si.findall(".//m:t", ns))
                )

        sheet_root = ET.fromstring(zf.read(target_path))
        rows = sheet_root.findall(".//m:sheetData/m:row", ns)
        for row in rows[1:]:
            vals = []
            for c in row.findall("m:c", ns):
                cell_type = c.attrib.get("t")
                v = c.find("m:v", ns)
                if v is None or v.text is None:
                    vals.append(None)
                elif cell_type == "s":
                    vals.append(shared_strings[int(v.text)])
                else:
                    vals.append(v.text)
            if len(vals) >= 2 and vals[0] is not None and vals[1] is not None:
                room = str(vals[0]).strip()
                try:
                    capacities[room] = int(round(float(vals[1])))
                except (ValueError, TypeError):
                    continue

    return capacities


def parse_time_to_minutes(time_str: str) -> int:
    """'08:30:00' veya '08:30' biçimindeki saati gece yarısından dakikaya çevirir."""
    parts = str(time_str).strip().split(":")
    hours = int(parts[0])
    minutes = int(parts[1])
    return hours * 60 + minutes


def compute_mape(y_true: np.ndarray, y_pred: np.ndarray) -> float:
    """Sıfır bölme korumalı MAPE (%) hesaplar."""
    y_true = np.asarray(y_true, dtype=float)
    y_pred = np.asarray(y_pred, dtype=float)
    mask = y_true != 0
    if not np.any(mask):
        return 0.0
    return float(np.mean(np.abs((y_true[mask] - y_pred[mask]) / y_true[mask])) * 100.0)


def evaluate_predictions(
    df_meta: pd.DataFrame,
    y_true: np.ndarray,
    y_pred: np.ndarray,
) -> Dict[str, object]:
    """
    Oda bazlı, Kat Toplamı bazlı ve Zirve Saat (10:20-14:30) bazlı metrikleri hesaplar.
    df_meta en az ['YIL', 'DONEM', 'GUN_NO', 'TIMESLOT_MIN', 'KAT'] sütunlarını içermelidir.
    """
    y_true = np.asarray(y_true, dtype=float)
    y_pred = np.asarray(y_pred, dtype=float)

    mse = float(mean_squared_error(y_true, y_pred))
    rmse = float(np.sqrt(mse))
    mae = float(mean_absolute_error(y_true, y_pred))
    r2 = float(r2_score(y_true, y_pred))
    mape = compute_mape(y_true, y_pred)

    # Kat toplamı bazlı değerlendirme: aynı zaman dilimi ve kattaki tüm sınıfların toplamı
    eval_df = df_meta[["YIL", "DONEM", "GUN_NO", "TIMESLOT_MIN", "KAT"]].copy()
    eval_df["y_true"] = y_true
    eval_df["y_pred"] = y_pred
    floor_agg = eval_df.groupby(
        ["YIL", "DONEM", "GUN_NO", "TIMESLOT_MIN", "KAT"], as_index=False
    )[["y_true", "y_pred"]].sum()
    floor_mae = float(mean_absolute_error(floor_agg["y_true"], floor_agg["y_pred"]))
    floor_rmse = float(
        np.sqrt(mean_squared_error(floor_agg["y_true"], floor_agg["y_pred"]))
    )

    # Zirve saat (10:20 - 14:30 -> 620 <= TIMESLOT_MIN <= 870)
    peak_mask = (eval_df["TIMESLOT_MIN"] >= PEAK_START_MIN) & (
        eval_df["TIMESLOT_MIN"] <= PEAK_END_MIN
    )
    peak_df = eval_df.loc[peak_mask]
    peak_mae = float(mean_absolute_error(peak_df["y_true"], peak_df["y_pred"]))
    peak_rmse = float(
        np.sqrt(mean_squared_error(peak_df["y_true"], peak_df["y_pred"]))
    )

    return {
        "n_samples": int(len(y_true)),
        "room_level": {
            "mse": round(mse, 4),
            "rmse": round(rmse, 4),
            "mae": round(mae, 4),
            "r2": round(r2, 4),
            "mape": round(mape, 4),
        },
        "floor_level": {
            "n_groups": int(len(floor_agg)),
            "mae": round(floor_mae, 4),
            "rmse": round(floor_rmse, 4),
        },
        "peak_hour": {
            "window": "10:20-14:30 (620-870 min)",
            "n_samples": int(len(peak_df)),
            "mae": round(peak_mae, 4),
            "rmse": round(peak_rmse, 4),
        },
    }


def predict_historical_mean(
    train_df: pd.DataFrame, test_df: pd.DataFrame
) -> np.ndarray:
    """
    Sıfır veri sızıntısıyla yalnızca eğitim kümesinden tarihsel ortalama hesaplar.
    Hiyerarşik geri düşüş:
      1) (DERSLIK, GUN_NO, TIMESLOT_MIN)
      2) (DERSLIK, TIMESLOT_MIN)
      3) (DERSLIK)
      4) Eğitim kümesi genel ortalaması
    """
    g3 = (
        train_df.groupby(["DERSLIK", "GUN_NO", "TIMESLOT_MIN"])[TARGET_COL]
        .mean()
        .to_dict()
    )
    g2 = train_df.groupby(["DERSLIK", "TIMESLOT_MIN"])[TARGET_COL].mean().to_dict()
    g1 = train_df.groupby("DERSLIK")[TARGET_COL].mean().to_dict()
    global_mean = float(train_df[TARGET_COL].mean())

    preds = np.empty(len(test_df), dtype=float)
    for i, row in enumerate(
        test_df[["DERSLIK", "GUN_NO", "TIMESLOT_MIN"]].itertuples(index=False)
    ):
        d, g, t = row
        if (d, g, t) in g3:
            preds[i] = g3[(d, g, t)]
        elif (d, t) in g2:
            preds[i] = g2[(d, t)]
        elif d in g1:
            preds[i] = g1[d]
        else:
            preds[i] = global_mean
    return preds


def save_split_datasets(
    train_le: pd.DataFrame,
    test_le: pd.DataFrame,
    train_ohe: pd.DataFrame,
    test_ohe: pd.DataFrame,
    suffix: str,
    out_dir: Path,
) -> None:
    """Hem Label Encoded hem OHE için tam tablo ve X/y dosyalarını kaydeder."""
    # Label Encoded
    train_le.to_csv(out_dir / f"train_{suffix}.csv", index=False, encoding="utf-8")
    test_le.to_csv(out_dir / f"test_{suffix}.csv", index=False, encoding="utf-8")

    train_le[FEATURE_COLS].to_csv(
        out_dir / f"X_train_{suffix}.csv", index=False, encoding="utf-8"
    )
    test_le[FEATURE_COLS].to_csv(
        out_dir / f"X_test_{suffix}.csv", index=False, encoding="utf-8"
    )
    train_le[[TARGET_COL]].to_csv(
        out_dir / f"y_train_{suffix}.csv", index=False, encoding="utf-8"
    )
    test_le[[TARGET_COL]].to_csv(
        out_dir / f"y_test_{suffix}.csv", index=False, encoding="utf-8"
    )

    # One-Hot Encoded
    ohe_feat_cols = [c for c in train_ohe.columns if c != TARGET_COL]
    train_ohe.to_csv(
        out_dir / f"train_{suffix}_ohe.csv", index=False, encoding="utf-8"
    )
    test_ohe.to_csv(out_dir / f"test_{suffix}_ohe.csv", index=False, encoding="utf-8")

    train_ohe[ohe_feat_cols].to_csv(
        out_dir / f"X_train_{suffix}_ohe.csv", index=False, encoding="utf-8"
    )
    test_ohe[ohe_feat_cols].to_csv(
        out_dir / f"X_test_{suffix}_ohe.csv", index=False, encoding="utf-8"
    )
    train_ohe[[TARGET_COL]].to_csv(
        out_dir / f"y_train_{suffix}_ohe.csv", index=False, encoding="utf-8"
    )
    test_ohe[[TARGET_COL]].to_csv(
        out_dir / f"y_test_{suffix}_ohe.csv", index=False, encoding="utf-8"
    )


def run_preprocessing() -> Tuple[pd.DataFrame, Dict[str, object], Dict[str, object]]:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Tüm dönemlik CSV dosyalarını birleştir
    csv_files = sorted(glob.glob(str(DATA_CSV_DIR / "*.csv")))
    if not csv_files:
        raise FileNotFoundError(f"CSV dosyası bulunamadı: {DATA_CSV_DIR}")

    dfs = []
    for path in csv_files:
        part = pd.read_csv(path, sep=";", encoding="utf-8-sig")
        dfs.append(part)
    df = pd.concat(dfs, ignore_index=True)

    # Metin sütunlarını temizle
    df["DONEM"] = df["DONEM"].astype(str).str.strip()
    df["DERSLIK"] = df["DERSLIK"].astype(str).str.strip()
    df["BASLANGIC_SAATI"] = df["BASLANGIC_SAATI"].astype(str).str.strip()

    # 2. KAPASITE eksik değerlerini sıfır veri sızıntısıyla deterministik doldur
    excel_caps = load_excel_capacities(EXCEL_PATH, "derslik kapasiteleri veri")
    kapasite_source: Dict[str, str] = {}

    for room in sorted(df["DERSLIK"].unique()):
        room_mask = df["DERSLIK"] == room
        has_nan = df.loc[room_mask, "KAPASITE"].isna().any()
        if not has_nan:
            kapasite_source[room] = "csv"
            continue

        if room in excel_caps:
            df.loc[room_mask & df["KAPASITE"].isna(), "KAPASITE"] = excel_caps[room]
            kapasite_source[room] = "excel_derslik_kapasiteleri_veri"
        elif room in ARCHITECTURAL_PLAN_CAPACITIES:
            df.loc[room_mask & df["KAPASITE"].isna(), "KAPASITE"] = (
                ARCHITECTURAL_PLAN_CAPACITIES[room]
            )
            kapasite_source[room] = "architectural_floor_plan"
        else:
            raise ValueError(
                f"Eksik KAPASITE için deterministik kaynak bulunamadı: {room}"
            )

    nan_remaining = int(df["KAPASITE"].isna().sum())
    assert nan_remaining == 0, f"KAPASITE sütununda {nan_remaining} NaN kaldı!"

    df["KAPASITE"] = df["KAPASITE"].round().astype(int)
    df["YIL"] = df["YIL"].astype(int)
    df["GUN_NO"] = df["GUN_NO"].astype(int)
    df["KAT"] = df["KAT"].astype(int)
    df[TARGET_COL] = df[TARGET_COL].astype(int)

    # 3. BASLANGIC_SAATI -> TIMESLOT_MIN
    df["TIMESLOT_MIN"] = df["BASLANGIC_SAATI"].map(parse_time_to_minutes).astype(int)

    # 4. Encoders sözlüğü (deterministik alfabetik sıralama)
    donem_classes = sorted(df["DONEM"].unique().tolist())
    derslik_classes = sorted(df["DERSLIK"].unique().tolist())
    donem_to_id = {name: idx for idx, name in enumerate(donem_classes)}
    id_to_donem = {str(idx): name for idx, name in enumerate(donem_classes)}
    derslik_to_id = {name: idx for idx, name in enumerate(derslik_classes)}
    id_to_derslik = {str(idx): name for idx, name in enumerate(derslik_classes)}

    # Label Encoded veri seti (7 öznitelik + hedef)
    df_le = pd.DataFrame(
        {
            "YIL": df["YIL"],
            "DONEM": df["DONEM"].map(donem_to_id).astype(int),
            "GUN_NO": df["GUN_NO"],
            "TIMESLOT_MIN": df["TIMESLOT_MIN"],
            "KAT": df["KAT"],
            "DERSLIK": df["DERSLIK"].map(derslik_to_id).astype(int),
            "KAPASITE": df["KAPASITE"],
            TARGET_COL: df[TARGET_COL],
        }
    )

    # One-Hot Encoded veri seti (DONEM ve DERSLIK OHE)
    df_for_ohe = df[FEATURE_COLS + [TARGET_COL]].copy()
    df_for_ohe["DONEM"] = pd.Categorical(df_for_ohe["DONEM"], categories=donem_classes)
    df_for_ohe["DERSLIK"] = pd.Categorical(
        df_for_ohe["DERSLIK"], categories=derslik_classes
    )
    df_ohe = pd.get_dummies(
        df_for_ohe, columns=["DONEM", "DERSLIK"], dtype=int
    )
    ohe_feature_cols = [c for c in df_ohe.columns if c != TARGET_COL]
    df_ohe = df_ohe[ohe_feature_cols + [TARGET_COL]]

    # 5. İki ayrı bölme stratejisi
    # 5a) Rastgele %80 Eğitim / %20 Test (random_state=42)
    idx_all = np.arange(len(df))
    train_idx_rand, test_idx_rand = train_test_split(
        idx_all, test_size=0.20, random_state=42, shuffle=True
    )
    save_split_datasets(
        df_le.iloc[train_idx_rand].reset_index(drop=True),
        df_le.iloc[test_idx_rand].reset_index(drop=True),
        df_ohe.iloc[train_idx_rand].reset_index(drop=True),
        df_ohe.iloc[test_idx_rand].reset_index(drop=True),
        suffix="random_80_20",
        out_dir=OUTPUT_DIR,
    )

    # 5b) Kronolojik Ayrım (2019-2023 Eğitim / 2024 Test)
    train_mask_chrono = df["YIL"] <= 2023
    test_mask_chrono = df["YIL"] == 2024
    save_split_datasets(
        df_le.loc[train_mask_chrono].reset_index(drop=True),
        df_le.loc[test_mask_chrono].reset_index(drop=True),
        df_ohe.loc[train_mask_chrono].reset_index(drop=True),
        df_ohe.loc[test_mask_chrono].reset_index(drop=True),
        suffix="chronological",
        out_dir=OUTPUT_DIR,
    )

    # Temizlenmiş ham özet tabloyu da kaydet
    df[FEATURE_COLS + [TARGET_COL, "BASLANGIC_SAATI", "DONEM_KODU"]].to_csv(
        OUTPUT_DIR / "full_cleaned.csv", index=False, encoding="utf-8"
    )

    # 6. encoders.json dosyasını kaydet
    rooms_meta: Dict[str, Dict[str, object]] = {}
    node_id_to_derslik: Dict[str, str] = {}
    for room in derslik_classes:
        sub = df.loc[df["DERSLIK"] == room]
        node_id = room.replace(" ", "")
        rooms_meta[room] = {
            "id": derslik_to_id[room],
            "node_id": node_id,
            "kat": int(sub["KAT"].iloc[0]),
            "kapasite": int(sub["KAPASITE"].iloc[0]),
            "kapasite_source": kapasite_source[room],
        }
        node_id_to_derslik[node_id] = room

    encoders_payload: Dict[str, object] = {
        "n_rows_total": int(len(df)),
        "csv_files_merged": [os.path.basename(p) for p in csv_files],
        "feature_columns": FEATURE_COLS,
        "ohe_feature_columns": ohe_feature_cols,
        "target_column": TARGET_COL,
        "donem_to_id": donem_to_id,
        "id_to_donem": id_to_donem,
        "derslik_to_id": derslik_to_id,
        "id_to_derslik": id_to_derslik,
        "rooms": rooms_meta,
        "node_id_to_derslik": node_id_to_derslik,
        "splits": {
            "random_80_20": {
                "train_rows": int(len(train_idx_rand)),
                "test_rows": int(len(test_idx_rand)),
                "random_state": 42,
            },
            "chronological": {
                "train_years": sorted(df.loc[train_mask_chrono, "YIL"].unique().tolist()),
                "test_years": sorted(df.loc[test_mask_chrono, "YIL"].unique().tolist()),
                "train_rows": int(train_mask_chrono.sum()),
                "test_rows": int(test_mask_chrono.sum()),
            },
        },
    }
    with open(OUTPUT_DIR / "encoders.json", "w", encoding="utf-8") as f:
        json.dump(encoders_payload, f, ensure_ascii=False, indent=2)

    # 7. Proposal Tablo 1 Baz Modelleri (Room-Capacity ve Historical-Mean)
    baselines_metrics: Dict[str, object] = {}
    split_defs = {
        "random_80_20": (
            df_le.iloc[train_idx_rand].reset_index(drop=True),
            df_le.iloc[test_idx_rand].reset_index(drop=True),
        ),
        "chronological_2024": (
            df_le.loc[train_mask_chrono].reset_index(drop=True),
            df_le.loc[test_mask_chrono].reset_index(drop=True),
        ),
    }

    for split_name, (tr_df, te_df) in split_defs.items():
        y_test = te_df[TARGET_COL].to_numpy(dtype=float)

        # Baz Model 1: Room-Capacity Baseline (y_hat = KAPASITE)
        y_pred_cap = te_df["KAPASITE"].to_numpy(dtype=float)
        cap_metrics = evaluate_predictions(te_df, y_test, y_pred_cap)

        # Baz Model 2: Historical-Mean Baseline (yalnızca eğitim verisinden)
        y_pred_hist = predict_historical_mean(tr_df, te_df)
        hist_metrics = evaluate_predictions(te_df, y_test, y_pred_hist)

        baselines_metrics[split_name] = {
            "room_capacity_baseline": {
                "description": "Predicts full classroom capacity (KAPASITE) for every active session.",
                **cap_metrics,
            },
            "historical_mean_baseline": {
                "description": (
                    "Predicts training-set historical mean of OGRENCI_MODEL for "
                    "(DERSLIK, GUN_NO, TIMESLOT_MIN) with hierarchical fallback to "
                    "(DERSLIK, TIMESLOT_MIN) -> (DERSLIK) -> global train mean."
                ),
                **hist_metrics,
            },
        }

    with open(OUTPUT_DIR / "baselines_metrics.json", "w", encoding="utf-8") as f:
        json.dump(baselines_metrics, f, ensure_ascii=False, indent=2)

    return df_le, encoders_payload, baselines_metrics


if __name__ == "__main__":
    df_clean, encoders, baselines = run_preprocessing()
    print(f"[OK] Toplam birleştirilen kayıt: {len(df_clean)} | NaN sayısı: {int(df_clean.isna().sum().sum())}")
    print(f"[OK] Kayıt klasörü: {OUTPUT_DIR}")
    print("\n--- Proposal Tablo 1 Baz Modelleri Özeti ---")
    for split_name, models in baselines.items():
        print(f"\nSplit: {split_name}")
        for m_name, res in models.items():
            rl = res["room_level"]
            fl = res["floor_level"]
            pk = res["peak_hour"]
            print(
                f"  {m_name:26s} | Room RMSE={rl['rmse']:6.2f}, MAE={rl['mae']:5.2f}, R2={rl['r2']:7.4f}, MAPE={rl['mape']:6.2f}% "
                f"| Floor MAE={fl['mae']:6.2f}, RMSE={fl['rmse']:6.2f} "
                f"| Peak MAE={pk['mae']:5.2f}, RMSE={pk['rmse']:6.2f}"
            )
