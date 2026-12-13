# M Blok Sınıf Mevcudu Tahmini – Makine Öğrenmesi Modelleri (`ml_models/`)

Bu klasör, **FENG 497 Bitirme Projesi** kapsamında M Bloktaki **35 dersliğin (`M 01` – `M 511`)** afet anındaki öğrenci mevcudunu ve tahmin güven skorunu (`confidence`) tahmin etmek üzere geliştirilen Makine Öğrenmesi modellerini, veri setlerini, 2025–2030 yıl bazlı projeksiyon çıktılarını ve teknik raporları içerir. Klasör dışarıdaki başka hiçbir dizine bağımlı olmadan kendi kendine yetecek (self-contained) şekilde düzenlenmiştir.

---

## 1. Seçilen Nihai Model ve Tahmin Mantığı

Karşılaştırma amacıyla 4 farklı model ailesinden toplam **10 Makine Öğrenmesi modeli** ile Proposal kapsamında belirlenen **2 baz model** (`Room-Capacity` ve `Historical-Mean`) birebir aynı veri setleri üzerinde test edilmiştir.

* **Seçilen Nihai Birincil Model:** `KNeighborsRegressor` (**KNN – Manhattan Mesafesi `p=1`**, 43 sütunlu One-Hot Encoding + `StandardScaler`)
  * **Neden Seçildi?** Dönem içi (%80/%20) testinde tüm oda, kat toplamı ve zirve saat metriklerinde 1. sırada (`R² = 0.8189`, `MAE = 5.94 kişi`), kronolojik 2024 testinde ise Oda `MAE` (`11.13 kişi`) ve Zirve Saat `MAE` (`10.92 kişi`) metriklerinde 1. sırada yer almıştır. Dosya boyutu yalnızca `105–131 KB` olup proje proposal'ındaki ana model tercihiyle birebir örtüşmektedir.
  * **Yedek Doğrulama Modeli:** `HistGradientBoostingRegressor` (Doğal Kategorik, `54 KB`, Kronolojik 2024 `R² = 0.5667`, `RMSE = 14.18`).
* **Değişken Katılım Katsayısı (`alpha`):** Modeller derse kayıtlı tavan öğrenci sayısını (`raw_enrolled_pred`) tahmin eder. Fiziksel anlık sınıf mevcudu, dışarıdan değiştirilebilen katılım katsayısı `alpha` (varsayılan `0.70`) ile çarpılarak (`count = round(alpha * raw_enrolled_pred)`) hesaplanır.
* **2025–2030 Yıllık Oransal Artış Trendi (`Trend-Adjusted KNN`):** 2021 pandemi dönemindeki olağan dışı düşüş istisna tutularak, 2022–2024 arası kapasite-ağırlıklı gerçek doluluk artışından ampirik yıllık büyüme oranı **`%4.70/yıl` (`g = 0.0470`)** hesaplanmıştır. 2025–2030 arası her yılın tahmini bu katsayıyla oransal olarak büyütülür ve hiçbir sınıf fiziksel koltuk kapasitesini (`KAPASITE`) aşmaz.
* **Sensör Verisiyle Kalibrasyon Desteği:** Tüm eğitim betiklerinde gerçek saha kişi sayımı verisi geldiğinde `alpha` değerini kalibre eden ve yüksek ağırlıkla yeniden eğitim yapabilen altyapı hazırdır.

---

## 2. Veri Seti ve Test Stratejisi

* **Veri Kaynağı:** `raw_data_csv/` klasöründeki 2019–2024 dönemlerine ait 10 CSV dosyasının birleştirilmesiyle elde edilen **10.526 ders oturumu** (0 eksik değer). Eksik kapasiteler (`M 104 = 48`, `M 105 = 48`, `M 501 = 40`) AutoCAD mimari kat planından deterministik olarak doldurulmuştur.
* **İki Ayrı Değerlendirme Stratejisi:**
  1. **Kronolojik Ayrım (2019–2023 Eğitim / 2024 Test — 9.405 / 1.121 kayıt):** YIL bazlı `GroupKFold(n_splits=4)` ile gelecek yıl genellemesini ölçer.
  2. **Rastgele %80 / %20 Ayrımı (8.420 / 2.106 kayıt, `random_state=42`):** 5-Katlı `KFold` ile dönem içi enterpolasyon doğruluğunu ölçer.

---

## 3. On Model ve İki Baz Modelin Performans Karşılaştırması

### A. Kronolojik Ayrım (2019–2023 Eğitim → 2024 Test)

| Sıra | Model Adı | Klasör | Room RMSE | Room MAE | Room R² | Floor MAE / RMSE | Peak (10:20–14:30) MAE / RMSE | Boyut |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **1** | **HistGradientBoosting (Yedek)** | `neural_and_catboost/` | **14.18** | 11.24 | **0.5667** | 22.78 / **29.86** | 10.97 / **13.80** | **0.054 MB** |
| **2** | ExtraTrees Regressor | `neural_and_catboost/` | 14.31 | 11.17 | 0.5589 | 23.18 / 30.62 | **10.92** / 14.00 | 3.362 MB |
| **3** | **KNeighborsRegressor (SEÇİLEN – `k=45, L1`)** | `classical_models/` | 14.36 | **11.13** | 0.5555 | 23.75 / 31.43 | **10.92** / 14.07 | **0.105 MB** |
| **4** | XGBRegressor | `gradient_boosting/` | 14.51 | 11.29 | 0.5463 | **22.55** / 30.11 | 11.05 / 14.23 | 0.015 MB |
| **5** | LGBMRegressor | `gradient_boosting/` | 14.52 | 11.30 | 0.5460 | 22.57 / 30.15 | 11.05 / 14.23 | 0.026 MB |
| **6** | RandomForestRegressor | `random_forest/` | 14.56 | 11.41 | 0.5435 | 24.04 / 31.50 | 11.16 / 14.27 | 2.013 MB |
| **7** | Ridge Regression | `classical_models/` | 15.08 | 11.56 | 0.5099 | 27.27 / 36.65 | 11.31 / 14.74 | 0.002 MB |
| **8** | Linear Regression (OLS) | `classical_models/` | 15.20 | 11.75 | 0.5025 | 28.16 / 37.89 | 11.51 / 14.82 | 0.003 MB |
| **9** | SVR (RBF) | `classical_models/` | 15.24 | 11.56 | 0.4998 | 27.40 / 36.65 | 11.21 / 14.80 | 0.113 MB |
| **10** | MLPRegressor | `neural_and_catboost/` | 16.30 | 12.81 | 0.4276 | 27.36 / 35.73 | 11.96 / 15.29 | 0.116 MB |
| **Baz 1** | Historical-Mean Baseline | `processed_data/` | 16.51 | 12.87 | 0.4125 | 25.19 / 33.31 | 12.51 / 16.27 | — |
| **Baz 2** | Room-Capacity Baseline | `processed_data/` | 27.02 | 22.19 | -0.5727 | 79.46 / 92.33 | 21.85 / 26.49 | — |

### B. Rastgele %80 / %20 Ayrımı (Dönem İçi Enterpolasyon)

| Sıra | Model Adı | Room RMSE | Room MAE | Room R² | Floor MAE / RMSE | Peak MAE / RMSE | Boyut |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **1** | **KNeighborsRegressor (SEÇİLEN – `k=3, L1`)** | **9.01** | **5.94** | **0.8189** | **7.39 / 10.95** | **6.23 / 9.07** | **0.131 MB** |
| **2** | ExtraTrees Regressor | 9.75 | 6.77 | 0.7879 | 8.37 / 11.87 | 7.11 / 10.15 | 48.65 MB |
| **3** | MLPRegressor | 10.55 | 7.15 | 0.7513 | 8.84 / 12.94 | 7.46 / 10.85 | 0.359 MB |
| **4** | HistGradientBoosting | 10.68 | 7.79 | 0.7452 | 9.55 / 13.02 | 8.27 / 11.22 | 2.773 MB |
| **5** | RandomForestRegressor | 10.70 | 7.67 | 0.7443 | 9.42 / 13.07 | 7.96 / 10.98 | 28.95 MB |
| **6** | XGBRegressor | 10.86 | 7.59 | 0.7365 | 9.32 / 13.29 | 8.43 / 11.84 | 3.286 MB |
| **7** | LGBMRegressor | 11.40 | 8.50 | 0.7101 | 10.27 / 13.80 | 8.82 / 11.73 | 0.964 MB |
| **8** | SVR (RBF) | 13.15 | 9.77 | 0.6137 | 12.06 / 16.35 | 9.86 / 13.12 | 0.123 MB |
| **9** | Ridge Regression | 13.80 | 10.65 | 0.5750 | 13.26 / 17.35 | 10.74 / 13.70 | 0.002 MB |
| **10** | Linear Regression (OLS) | 13.80 | 10.65 | 0.5748 | 13.26 / 17.36 | 10.74 / 13.70 | 0.003 MB |

---

## 4. Klasör ve Dosya Haritası (Hangi Dosya Nerede?)

* **`README.md`**: Bu genel özet ve klasör rehberi.
* **`preprocess.py`**: Ham CSV dosyalarını birleştiren, eksik kapasiteleri dolduran, ortak eğitim/test veri setlerini ve baz modelleri üreten ön-işleme betiği.
* **`raw_data_csv/`**: 2019–2024 dönemlerine ait 10 adet ham dönemlik CSV veri dosyası.
* **`processed_data/`**: Tüm modellerin ortak kullandığı Label Encoded ve One-Hot Encoded (`_ohe.csv`) eğitim/test tabloları, sınıf/kapasite eşleşme sözlüğü (`encoders.json`) ve baz model sonuçları (`baselines_metrics.json`).
* **`classical_models/` *(Seçilen Nihai Model Klasörü — KNN, SVR, Ridge, Linear)***:
  * `knn_model_chronological.joblib` (105 KB) ve `knn_model_random_80_20.joblib` (131 KB): Seçilen nihai KNN modelleri.
  * `offline_occupancy_bundle.json` (263.6 KB): 3 dönem (`Güz, Bahar, Yaz`) × 6 gün × 14 resmi ders saati (`08:30–20:30`) × 35 sınıf için 2025–2030 yıllarını kapsayan çevrimdışı (offline) hazır tahmin paketi (`base_year: 2024`, `annual_growth_rate: 0.047`, `default_alpha: 0.70`).
  * `yearly_forecasts/predicted_occupancy_2025.json` ... `predicted_occupancy_2030.json`: 2025–2030 yıllarının her biri için ayrı ayrı üretilmiş örnek dönem-saat tahmin JSON dosyaları ve ampirik trend özeti (`trend_analysis.json`).
  * `yearly_trend_summary.csv` ve `yearly_trend_2025_2030.png`: 2025–2030 yılları arasındaki doluluk artış tablosu ve grafiği.
  * `train_classical.py`, `trend_forecast_2025_2030.py`, `build_offline_bundle.py`: Eğitim, yıllık trend ve çevrimdışı paket üretim betikleri.
  * `metrics.json`, `actual_vs_predicted.png`, `teknik_aciklama_raporu.pdf`: Değerlendirme sonuçları, grafik ve teknik rapor.
* **`neural_and_catboost/`**: Yedek model (`histgb_model_chronological.joblib`, 54 KB), `ExtraTreesRegressor`, `MLPRegressor` modelleri, eğitim betiği (`train_neural_catboost.py`), metrikler, grafik ve `teknik_aciklama_raporu.pdf`.
* **`gradient_boosting/`**: `XGBRegressor` ve `LGBMRegressor` modelleri, eğitim betiği (`train_gb.py`), metrikler, grafik ve `teknik_aciklama_raporu.pdf`.
* **`random_forest/`**: `RandomForestRegressor` modelleri, eğitim betiği (`train_rf.py`), metrikler, grafik ve `teknik_aciklama_raporu.pdf`.
* **`FENG497_Nihai_10_Model_Karsilastirma_ve_Karar_Raporu.pdf`**: 10 model + 2 baz modelin genel karşılaştırma raporu.
* **`FENG497_Nihai_Model_Secim_Karari_Raporu.pdf`**: `KNeighborsRegressor` (KNN) modelinin neden seçildiğini açıklayan nihai karar raporu.
