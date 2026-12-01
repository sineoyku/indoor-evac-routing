# M Blok Sınıf Mevcudu Tahmini – Makine Öğrenmesi Modelleri (`ml_models`)

Bu klasör, **FENG 497 Bitirme Projesi** kapsamında M Bloktaki **35 dersliğin (`M 01` – `M 511`)** afet anındaki öğrenci mevcudunu ve tahmin güven skorunu (`confidence`) hesaplayan **10 farklı Makine Öğrenmesi modelini**, Proposal baz modellerini, işlenmiş veri setlerini (`processed_data/`), dinamik katılım katsayısı (`alpha`) desteğini, sensör kalibrasyon altyapısını ve `routing/ccrp.py` uyumlu `predicted_occupancy.json` çıktılarını içerir.

> **🏆 Seçilen Nihai Birincil Model:** `KNeighborsRegressor` (**KNN – Manhattan Mesafesi `p=1`**, 43 OHE öznitelik + Pipeline `StandardScaler`, boyut: **105–131 KB**).  
> **Yedek / Kronolojik Doğrulama Partneri:** `HistGradientBoostingRegressor` (Doğal Kategorik, boyut: **54 KB**).

---

## 1. Nihai 10-Model ve Baz Model Karşılaştırma Özeti

### A. Kronolojik Ayrım (2019–2023 Eğitim $\rightarrow$ 2024 Test — 5 Yıl Sonrası Sensörsüz Senaryo)

| Sıra | Model Adı | Room RMSE | Room MAE | Room $R^2$ | Floor MAE / RMSE | Peak (10:20–14:30) MAE / RMSE | Boyut |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **1** | **HistGradientBoosting (Yedek Partner)** | **14.18** | 11.24 | **0.5667** | 22.78 / **29.86** | 10.97 / **13.80** | **0.054 MB** |
| **2** | ExtraTrees Regressor | 14.31 | 11.17 | 0.5589 | 23.18 / 30.62 | **10.92** / 14.00 | 3.362 MB |
| **3** | **KNeighborsRegressor (SEÇİLEN – `k=45, L1`)** | 14.36 | **11.13** | 0.5555 | 23.75 / 31.43 | **10.92** / 14.07 | **0.105 MB** |
| **4** | XGBRegressor (`depth=2, L1/L2`) | 14.51 | 11.29 | 0.5463 | **22.55** / 30.11 | 11.05 / 14.23 | 0.015 MB |
| **5** | LGBMRegressor (`depth=2, L1/L2`) | 14.52 | 11.30 | 0.5460 | 22.57 / 30.15 | 11.05 / 14.23 | 0.026 MB |
| **6** | RandomForestRegressor | 14.56 | 11.41 | 0.5435 | 24.04 / 31.50 | 11.16 / 14.27 | 2.013 MB |
| **7** | Ridge Regression (`alpha=1000`) | 15.08 | 11.56 | 0.5099 | 27.27 / 36.65 | 11.31 / 14.74 | 0.002 MB |
| **8** | Linear Regression (OLS) | 15.20 | 11.75 | 0.5025 | 28.16 / 37.89 | 11.51 / 14.82 | 0.003 MB |
| **9** | SVR (`RBF, C=1.0`) | 15.24 | 11.56 | 0.4998 | 27.40 / 36.65 | 11.21 / 14.80 | 0.113 MB |
| **10** | MLPRegressor (`64, 32`) | 16.30 | 12.81 | 0.4276 | 27.36 / 35.73 | 11.96 / 15.29 | 0.116 MB |
| **Baz 1** | Historical-Mean Baseline | 16.51 | 12.87 | 0.4125 | 25.19 / 33.31 | 12.51 / 16.27 | — |
| **Baz 2** | Room-Capacity Baseline | 27.02 | 22.19 | -0.5727 | 79.46 / 92.33 | 21.85 / 26.49 | — |

### B. Rastgele %80 / %20 Ayrımı (Dönem İçi Enterpolasyon)

| Sıra | Model Adı | Room RMSE | Room MAE | Room $R^2$ | Floor MAE / RMSE | Peak MAE / RMSE | Boyut |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **1** | **KNeighborsRegressor (SEÇİLEN – `k=3, L1`)** | **9.01** | **5.94** | **0.8189** | **7.39 / 10.95** | **6.23 / 9.07** | **0.131 MB** |
| **2** | ExtraTrees Regressor | 9.75 | 6.77 | 0.7879 | 8.37 / 11.87 | 7.11 / 10.15 | 48.65 MB |
| **3** | MLPRegressor `(128, 64, 32)` | 10.55 | 7.15 | 0.7513 | 8.84 / 12.94 | 7.46 / 10.85 | 0.359 MB |
| **4** | HistGradientBoosting | 10.68 | 7.79 | 0.7452 | 9.55 / 13.02 | 8.27 / 11.22 | 2.773 MB |
| **5** | RandomForestRegressor | 10.70 | 7.67 | 0.7443 | 9.42 / 13.07 | 7.96 / 10.98 | 28.95 MB |
| **6** | XGBRegressor | 10.86 | 7.59 | 0.7365 | 9.32 / 13.29 | 8.43 / 11.84 | 3.286 MB |
| **7** | LGBMRegressor | 11.40 | 8.50 | 0.7101 | 10.27 / 13.80 | 8.82 / 11.73 | 0.964 MB |
| **8** | SVR (`RBF, C=50`) | 13.15 | 9.77 | 0.6137 | 12.06 / 16.35 | 9.86 / 13.12 | 0.123 MB |
| **9** | Ridge Regression (`alpha=50`) | 13.80 | 10.65 | 0.5750 | 13.26 / 17.35 | 10.74 / 13.70 | 0.002 MB |
| **10** | Linear Regression (OLS) | 13.80 | 10.65 | 0.5748 | 13.26 / 17.36 | 10.74 / 13.70 | 0.003 MB |
| **Baz 1** | Historical-Mean Baseline | 16.54 | 12.51 | 0.3890 | 15.47 / 20.60 | 12.49 / 16.42 | — |
| **Baz 2** | Room-Capacity Baseline | 28.84 | 24.31 | -0.8569 | 34.84 / 42.27 | 23.77 / 28.15 | — |

---

## 2. Hızlı Kurulum, Test ve Kullanım

### Gerekli Kütüphaneler
```bash
pip install numpy pandas scikit-learn xgboost lightgbm joblib matplotlib
```

### Seçilen KNN Modelini 1 Saniyede Test Etme
```bash
python -c "import joblib, pandas as pd; from sklearn.metrics import mean_absolute_error, r2_score; X = pd.read_csv('ml_models/processed_data/X_test_random_ohe.csv'); y = pd.read_csv('ml_models/processed_data/y_test_random.csv').squeeze(); m = joblib.load('ml_models/classical_models/knn_model_random_80_20.joblib'); p = m.predict(X); print(f'KNN Test MAE: {mean_absolute_error(y, p):.4f}, R2: {r2_score(y, p):.4f}')"
```

### `routing/ccrp.py` ile Kullanım (Dinamik `alpha` Desteği)
Her model klasöründe `routing/ccrp.py` ile birebir uyumlu `predicted_occupancy.json` çıktısı bulunur (`alpha=0.70` varsayılanı ile; `generate_predicted_occupancy_json(..., alpha=...)` üzerinden dinamik değiştirilebilir):

```python
import json

with open("ml_models/classical_models/predicted_occupancy.json", "r", encoding="utf-8") as f:
    data = json.load(f)

occ_for_ccrp = {room_id: info["count"] for room_id, info in data["occupancy"].items()}
print("Alpha:", data["attendance_alpha"], "| M302:", data["occupancy"]["M302"])
```

### Sensör Verisiyle Kalibrasyon ve Yeniden Eğitim
Sahadan gerçek kişi sayımı / sensör verisi (`sensor_csv_path`) geldiğinde, tüm eğitim betiklerindeki `calibrate_and_retrain_with_sensors(model_path, sensor_csv_path, sensor_weight=5.0, save_path=...)` fonksiyonu:
1. Mevcut modelin sensör verisine göre hatasını ölçer,
2. Gerçek katılım oranını (`alpha_calibrated`) ampirik olarak hesaplar,
3. Sensör kayıtlarını yüksek ağırlıkla ekleyip modeli yeniden eğitir (`compress=3`).

### Mobil Uygulama (React Native) İçin Çevrimdışı KNN Paketi (`offline_occupancy_bundle.json`)
Bulut sunucu veya Python olmadan doğrudan telefonun içinde çalışması için seçilen KNN modelinden (`knn_model_chronological.joblib`) önceden hesaplanmış **262 KB** boyutundaki paket üretilmiştir (`classical_models/offline_occupancy_bundle.json`).

* **Kapsam:** 3 Dönem (`Güz`, `Bahar`, `Yaz`) × 6 Gün (`1=Pzt..6=Cmt`) × 14 Resmi İEÜ Ders Saati (`08:30` – `20:30`) = **252 zaman dilimi × 35 sınıf (`M01`–`M511`)**.
* **Yeniden Üretmek İçin:** `python ml_models/classical_models/build_offline_bundle.py`
* **React Native / TypeScript Kullanımı:**

```typescript
import bundle from './offline_occupancy_bundle.json';

export function getOfflineOccupancy(
  term: 'Güz' | 'Bahar' | 'Yaz',
  day: number,      // 1=Pazartesi .. 6=Cumartesi
  slot: string,     // Örn: "10:20"
  alpha = bundle.default_alpha // Varsayılan: 0.70 (dinamik değiştirilebilir)
) {
  const key = `${term}_${day}_${slot}`;
  const slotData = (bundle.schedule as Record<string, any>)[key] || {};
  const result: Record<string, { count: number; confidence: number }> = {};

  for (const [roomId, info] of Object.entries<any>(slotData)) {
    const cap = (bundle.room_capacities as Record<string, number>)[roomId] ?? 100;
    result[roomId] = {
      count: Math.min(cap, Math.max(0, Math.round(info.raw * alpha))),
      confidence: info.conf,
    };
  }
  return result;
}
```

---

## 3. Detaylı PDF Raporları
* `FENG497_Nihai_10_Model_Karsilastirma_ve_Karar_Raporu.pdf`: 10 model + 2 baz modelin tam karşılaştırma raporu.
* `FENG497_Nihai_Model_Secim_Karari_Raporu.pdf`: Neden `KNeighborsRegressor` (KNN) modelinin seçildiğinin teknik gerekçesi.
* Her alt klasörde (`random_forest/`, `gradient_boosting/`, `classical_models/`, `neural_and_catboost/`): İlgili model ailesinin `teknik_aciklama_raporu.pdf` dosyası.
