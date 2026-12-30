# M Block Indoor Evacuation Navigation System

Earthquake-ready, offline-first indoor evacuation routing platform for **M Block (Floors 0–5)** at **Izmir University of Economics** (FENG 497 multidisciplinary capstone project: CENG, EEE, IE).

The system combines **on-device BLE beacon localization (LDA)**, **2025–2030 Trend-Adjusted KNN occupancy forecasting**, **crowdsourced Waze-style hazard reporting**, and **Capacity-Constrained Route Planning (CCRP)** — operating seamlessly both online with a central FastAPI server and fully offline on Android and iOS devices.

---

## Key Capabilities

- **6-Floor Architectural Building Graph (`data/m_block_graph.json`):**
  - Ground + Floors 1–5, **35 classrooms** (`M01`, `M101–M105`, `M201–M206`, `M301–M306`, `M401–M406`, `M501–M511`), **6 floor corridors** (`c0_2`, `c1_3`, `c2_3`, `c3_3`, `KOR`, `c5_3`), **2 staircases** (`North` & `South`), **2 outdoor exits** (`East Main Exit`, `South Emergency Exit`), and emergency-disabled elevators (**146 nodes, 334 directed edges, 1,915 total capacity**).
  - Positions, lengths and door widths come from the M Block architectural drawing (`1.15 m` F1–F4 doors, `0.99 m` M01 doors, `0.90 m` F5 doors, `4.00 m` floor height). Exit and stair widths and the `10.3 m` stair flights are assumptions that have not been measured on site.
- **Capacity-Constrained Routing (Online & On-Device CCRP):**
  - Central Python engine (`routing/ccrp.py`, Lu, George & Shekhar, 2005) and a 1:1 pure TypeScript on-device port (`mobile/src/algorithms/offlineCcrp.ts`, `0.0000 s` max diff across all 35 rooms, ~25 ms).
  - On peak 2026 occupancy (836 evacuees), CCRP clears M Block in **259 s** (`mean = 146.5 s`) vs **378 s** for capacity-blind shortest paths (**31% faster evacuation**).
  - **Zero-Mass Virtual Probes (`1e-5`):** Corridors and unoccupied rooms receive realistic, queue-aware CCRP routes and times without distorting building-wide totals.
  - **Reverse Dijkstra** is retained both as a Layer-2 fail-safe and as a live comparison toggle in the Admin panel.
- **2025–2030 Trend-Adjusted KNN Occupancy Forecast:**
  - Trained on 10 semesters (2019–2024, 10,526 sessions) with empirical `+4.70%/year` growth and `alpha = 0.70` attendance factor (`offline_occupancy_bundle.json`, 252 time slots × 35 rooms × 2025–2030, `0 / 52,920` mismatches between backend and mobile).
- **5/5 Hardware-Verified Kontakt.io BLE LDA Localization (Floor 4 Pilot):**
  - Exact TypeScript port (`ldaLocalizer.ts`) of the EE reference model (`model_kat4.json`, 5 s median chunks, 6-chunk / 30 s sliding window, 20 ms dedup, 30 s idle reset, `0.0000` probability diff across 3,016 recorded packets).
  - Supports all 5 physical beacons (`igAb`, `yC5V`, `Aqqw`, `0Xhb` via `0xD00D`, and `zvPw7A` via `0xFE6A` while strictly excluding `zvPw7A` iBeacon `3-10`), including Android 12+ `rawScanRecord` Scan Response parsing and `RxAndroidBle` manifest fixes.
- **Central FastAPI Backend (`backend/`):**
  - Deduplicated BLE presence tracking (`180 s` TTL), Waze-style hazard quorum (`3+` votes or `>= 20%` with min `2` votes), emergency occupancy `freeze/unfreeze`, and an event-driven RAM CCRP cache (`13/13` automated tests passing).
- **Dual-Role Cross-Platform Mobile App (Android & iOS):**
  - **Student Mode:** Ultra-clean 2-tab interface (`Route`, `Report`), `@std.izmirekonomi.edu.tr` registration/login, auto-login via `AsyncStorage`, prominent red evacuation time banner, and 4-layer interactive portrait floor map (`F0–F5`).
  - **Admin / Developer Panel:** 4-tab interface (`Route`, `Report`, `BLE Test`, `Settings`) with live Demo Date/Time selector (`2025–2030`, Draft + Apply), `CCRP | Reverse Dijkstra` toggle, real-time 1 s BLE stream, backend URL configuration, and Phase 1 Shaking Alert simulation.

---

## System Architecture

```text
+-------------------------------------------------------------------+
|               Mobile App (React Native 0.88 — iOS & Android)      |
|  - Auth & Persistence: Student/Admin Login + AsyncStorage         |
|  - BLE Localization:   Kontakt.io 0xD00D / 0xFE6A -> On-Device LDA|
|  - Offline Routing:    On-Device CCRP (TS) + Reverse Dijkstra     |
|  - Bundled Assets:     mBlockGraph.json, model_kat4.json, KNN JSON|
|  - Interactive UI:     6-Floor Portrait SVG Map + Hazard Reporting|
+----------------------------------+--------------------------------+
                                   | HTTP / JSON (LAN Wi-Fi, optional)
                                   | Automatic seamless fallback to Offline
                                   v
+-------------------------------------------------------------------+
|                Central Backend (FastAPI — Python)                 |
|  - PresenceStore:      Unique active users per room (180 s TTL)   |
|  - HazardQuorum:       Waze-style consensus per passage           |
|  - OccupancyEngine:    Hybrid live BLE + 2025-2030 KNN + Freeze   |
|  - Event-Driven Cache: Precomputed CCRP + Virtual Corridor Probes |
|  - Routing Core:       routing/ccrp.py (direct import)            |
+-------------------------------------------------------------------+
```

---

## Repository Structure

| Path | Purpose | Detailed Guide |
| --- | --- | --- |
| `mobile/` | React Native 0.88.1 cross-platform app (Android & iOS) | [`mobile/README.md`](mobile/README.md) |
| `backend/` | Central FastAPI server, presence, quorum, freeze, cache, and pytest suite | [`backend/README.md`](backend/README.md) |
| `routing/` | Core Python CCRP (`ccrp.py`) and Dijkstra baseline | [`routing/README.md`](routing/README.md) |
| `graph-builder/` | `capacities.py` (flow/travel-time model), `extract_dxf.py` (drawing to rooms and doors), `build_from_drawing.py` (6-floor generator) & `compare_graphs.py` (route changes) | — |
| `data/` | Active 6-floor `m_block_graph.json` and `examples/` prototype floor | — |
| `ml_models/` *(on `main` branch)* | 2019–2024 dataset preprocessing, 10-model comparison, and `offline_occupancy_bundle.json` generator | — |

---

## Quick Start

### 1. Clone the Repository
```bash
git clone <repository-url>
cd indoor-evac-routing
git checkout mobile-app
```

### 2. Start the Central Backend (Optional — App Also Works 100% Offline)
```bash
pip install -r backend/requirements.txt
uvicorn backend.main:app --host 0.0.0.0 --port 8000
```
- Swagger API docs: `http://localhost:8000/docs`
- Health check: `http://localhost:8000/api/v1/health`
- Automated backend tests (**13/13**):
  ```bash
  pytest backend/test_backend.py -v
  ```
- Build & validate the 6-floor M Block graph (`--apply` also replaces the graph and the floor shapes used by the app):
  ```bash
  python graph-builder/build_from_drawing.py
  ```

### 3. Build & Install the Mobile App
- **Android (Windows / macOS / Linux):** See [`mobile/README.md#android-setup--installation`](mobile/README.md#android-setup--installation) for both debug (`npm run android`) and standalone Release APK (`gradlew assembleRelease`) instructions (including the Windows short-path `C:\evac_mobile` workflow).
- **iOS (macOS + Xcode):** See [`mobile/README.md#ios-setup--installation`](mobile/README.md#ios-setup--installation) (`npm install` → `cd ios && pod install` → Xcode build to physical iPhone).

---

## User Manual (Quick Overview)

1. **Log In / Register:**
   - **Student:** Select `Student` → `Register`, enter your IEU username before `@std.izmirekonomi.edu.tr` and a password (min. 4 characters). You stay logged in automatically until you tap **Log Out**.
   - **Admin:** Select `Admin` → log in with `admin` / `admin123`.
2. **Viewing Your Evacuation Route (`Route` tab):**
   - If Floor 4 BLE beacons are nearby and Bluetooth is on, your class is detected automatically (`Detecting Location...`). Otherwise, tap **Change Class** to select any of the 35 classes or 6 floor corridors (`F0–F5`).
   - Follow the green evacuation path (amber dashed if passing an uncertain segment) toward your target exit. Switch `F0–F5` tabs above the map to inspect lower floors and ground-level exits.
3. **Reporting Blocked or Risky Passages (`Report` tab):**
   - Select any floor (`F0–F5`) and mark staircases, corridors, or exits as **Open**, **Uncertain**, or **Blocked**. Routes recalculate immediately (locally when offline; via Waze quorum building-wide when online).
4. **Admin Tools (`BLE Test` & `Settings` tabs):**
   - **Demo Date/Time (`Route`):** Toggle `Use Demo Date/Time`, pick Year (`2025–2030`), Term, Day, and Slot, then tap **Apply Demo Time** to preview occupancy growth and queue times.
   - **BLE Test:** Inspect live Kontakt.io RSSI readings (`igAb`, `zvPw7A`, `yC5V`, `0Xhb`, `Aqqw`), 6-chunk LDA warmup progress, and `Only Kontakt.io Beacons` filter.
   - **Settings:** Set LAN `Backend URL` (e.g. `http://192.168.1.35:8000`), toggle **Offline Fallback**, compare **CCRP (Capacity)** vs **Reverse Dijkstra**, test **Shaking Alert (Phase 1)**, or **Reset Local Class & Hazards**.

For full step-by-step usage, Offline + Online manual test checklists, and troubleshooting, see [`mobile/README.md`](mobile/README.md) and [`backend/README.md`](backend/README.md).
