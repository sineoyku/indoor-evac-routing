# M Block Evacuation — Mobile App (Android & iOS)

React Native (`0.88.1`, New Architecture + Hermes) cross-platform evacuation navigation application for **Izmir University of Economics — M Block (Floors 0–5)**.

Works **100% offline** (on-device CCRP + bundled 2025–2030 KNN + on-device BLE LDA) and automatically upgrades to **online collaborative routing** (live BLE presence + Waze hazard quorum + emergency occupancy freeze) whenever the central FastAPI server is reachable.

---

## Feature Overview

| Module | Implementation | Highlights |
| --- | --- | --- |
| **Auth & Persistence** | `src/services/authService.ts`, `localStorageService.ts`, `EntryScreen.tsx` | Student Login/Register (`@std.izmirekonomi.edu.tr`), Admin Login (`admin` / `admin123`), `AsyncStorage` serialized persistence (auto-login, saved class, hazards, backend URL, last username), confirmation-guarded **Log Out** |
| **On-Device CCRP** | `src/algorithms/offlineCcrp.ts` | Pure TS port of `routing/ccrp.py` (`0.0000 s` diff vs Python across 35 rooms, ~25 ms), non-blocking async scheduling, zero-mass (`1e-5`) corridor/empty-room probes, Reverse Dijkstra fail-safe & Admin toggle (`reverseDijkstra.ts`) |
| **BLE LDA Localization** | `src/services/bleLocalizationService.ts`, `ldaLocalizer.ts`, `BleTestScreen.tsx` | Continuous singleton scanner, 5/5 Kontakt.io beacons (`igAb`, `yC5V`, `Aqqw`, `0Xhb` via `0xD00D`; `zvPw7A` via `0xFE6A`, excluding `zvPw7A` iBeacon `3-10`), 5 s median / 30 s sliding window, smart startup detection, `AppState` foreground recovery |
| **2025–2030 KNN Forecast** | `src/services/offlineOccupancyService.ts`, `DemoTimeSelector.tsx` | Bundled `offline_occupancy_bundle.json` (252 slots × 35 rooms × 2025–2030), live clock default + Admin Draft & Apply demo selector |
| **6-Floor Interactive Map** | `src/components/FloorMapPlan.tsx`, `RoomPickerModal.tsx` | 4-layer portrait SVG map with the room and corridor shapes from the architectural drawing, two-finger zoom (`F0–F5`, 35 classes, 6 corridors, 2 exits), zero label overlap, amber dashed uncertain route segments, floor inspection tabs |
| **Hazard Reporting & Phase 1** | `src/screens/ReportScreen.tsx`, `ShakingScreen.tsx`, `SettingsScreen.tsx` | Instant offline overrides / online Waze quorum with pinned feedback banner, Phase 1 Drop-Cover-Hold On screen + backend occupancy freeze |

---

## Android Setup & Installation

### Prerequisites
- **Node.js** >= 20 and **npm**
- **JDK 17+** (`JAVA_HOME` configured)
- **Android SDK** (`ANDROID_HOME` configured, platform tools / `adb` on `PATH`)
- Physical Android device (Android 12+ recommended) with **USB Debugging** enabled

### Option A — Build & Install Standalone Release APK (Recommended for Phone Testing)

> **Windows Path Note:** If your repository sits inside a path containing spaces or non-ASCII characters, Gradle/CMake can fail. Copy `mobile/` to a short ASCII folder (`C:\evac_mobile`), build there, install via `adb`, and remove the temporary folder afterward.

**1. Build and install on connected Android phone (Windows CMD):**
```bat
robocopy "<PATH_TO_REPO>\mobile" "C:\evac_mobile" /E /XD node_modules android\build android\app\build android\.gradle .git
cd /d C:\evac_mobile
npm install
cd android
gradlew.bat assembleRelease
adb install -r C:\evac_mobile\android\app\build\outputs\apk\release\app-release.apk
```
*(If upgrading from a very old build that still had `neverForLocation` cached by Android 12+, run `adb uninstall com.mobile` once before `adb install`.)*

**2. Clean up temporary build folder (Windows CMD):**
```bat
cd /d C:\
C:\evac_mobile\android\gradlew.bat --stop 2>nul
adb kill-server 2>nul
taskkill /F /IM java.exe 2>nul
rmdir /s /q C:\evac_mobile
```

### Option B — Development Run (Metro + Android)
```bash
cd mobile
npm install
npm start          # Terminal 1
npm run android    # Terminal 2
```

### Required Android Permissions (Physical Phone)
When prompted on first launch:
1. Allow **Nearby devices** (`BLUETOOTH_SCAN`, `BLUETOOTH_CONNECT`).
2. Allow **Location → While using the app** with **Use precise location** toggled **ON**.
3. Keep Android's system **Location (GPS)** toggle **ON** in Quick Settings (mandatory on Android 12+ when `neverForLocation` is removed so the OS delivers Kontakt.io `0xD00D` Double Beacon packets).

---

## iOS Setup & Installation

### Prerequisites
- **macOS** with **Xcode 15.3+** (Swift 5.9.2+, required by `@react-native-async-storage/async-storage` v3)
- **Node.js** >= 20, **CocoaPods** (`gem install cocoapods` or `bundle install`)
- **Physical iPhone** running **iOS 15.1+** (CoreBluetooth BLE scanning requires a real iPhone; iOS Simulator does not support BLE hardware)

### Build & Run Steps (macOS)
```bash
cd mobile
npm install
cd ios
pod install        # Required to link @react-native-async-storage/async-storage v3 & react-native-ble-plx
open mobile.xcworkspace
```
Inside **Xcode**:
1. Select the `mobile` target → **Signing & Capabilities** → choose your own **Team** (Apple ID / Developer account) and update the Bundle Identifier if needed.
2. Connect your iPhone via USB, select it as the run destination, and press **Run (`Cmd + R`)**.
3. On first launch, approve **Bluetooth**, **Location**, and **Local Network** (needed for LAN FastAPI backend connections such as `http://192.168.x.x:8000`).

*(Note: `ios/mobile/Info.plist` already configures `NSBluetoothAlwaysUsageDescription`, `NSBluetoothPeripheralUsageDescription`, `NSLocationWhenInUseUsageDescription`, `NSLocalNetworkUsageDescription`, and `NSAllowsLocalNetworking = true`.)*

---

## User Manual

### 1. Login & Registration (`EntryScreen`)
- **Student Tab:**
  - **Register:** Enter only your IEU username before `@std.izmirekonomi.edu.tr` (e.g., `name.surname`) and choose a password (at least 4 characters). Accounts are stored locally on the device via `AsyncStorage`.
  - **Log In:** Sign in with a registered student account.
- **Admin Tab:**
  - Log in with **`admin`** / **`admin123`** (registration is disabled for Admin).
- **Auto-Login & Log Out:**
  - You stay logged in automatically across app restarts.
  - Tap **Log Out** in the top-right corner and confirm to return to the login screen; your last username/email is pre-filled (password stays empty).

### 2. Student Mode (`Route` | `Report`)
- **Route Tab:**
  - Displays your current class (or floor corridor), **Est. Evacuation Time** in the red banner, target exit, single-line class occupancy, and the 6-floor interactive SVG map (`F0–F5`).
  - Tap **Change Class** to manually pick any class or floor corridor (`F0–F5`) or tap **Return to Automatic Sensor** to resume live BLE detection.
- **Report Tab:**
  - Pick any floor (`F0–F5`) and mark staircases, corridors, or exits as **Open**, **Uncertain**, or **Blocked**. Your route updates immediately.

### 3. Admin / Developer Panel (`Route` | `Report` | `BLE Test` | `Settings`)
- **Route Tab:** Includes all Student features plus routing engine label (`Central CCRP Routing (Online)` / `On-Device CCRP + KNN` / `Offline Reverse Dijkstra`), building-wide `Mean` & `Last` egress summary, and **Use Demo Date/Time** (toggle ON → pick Year `2025–2030`, Term, Day, Slot → tap **Apply Demo Time**).
- **Report Tab:** Displays Waze quorum vote counts (`e.g., 1/3 blocked`) when connected to the central server.
- **BLE Test Tab:** Live 1 s stream of nearby BLE devices, **Only Kontakt.io Beacons** filter, 5 target beacon tiles (`igAb`, `zvPw7A`, `yC5V`, `0Xhb`, `Aqqw`), 6-chunk / 30 s LDA warmup bar, **Reset Window**, and actionable BT/Location alerts with **Retry** / **Settings**.
- **Settings Tab:**
  - **Central Backend Server:** Enter `http://<PC_LAN_IP>:8000` and tap **Apply & Reconnect**.
  - **Mode & Phase:** Toggle **Offline Fallback**, switch **Offline Routing Engine (`CCRP (Capacity)` | `Reverse Dijkstra`)**, or trigger **Shaking Alert (Phase 1)** (displays Drop-Cover-Hold On & freezes server occupancy).
  - **Local Data:** Tap **Reset Local Class & Hazards** to reset your saved class to `M01` and clear local overrides (preserves accounts and Backend URL).

---

## End-to-End Test Checklist

### TypeScript Static Check
```bash
cd mobile
npm ci
npx tsc --noEmit
```

### Offline Mode Checklist (Server Off)
1. **Auth & Persistence:** Register a student → force-close & reopen app (auto-login without login flash) → **Log Out** → confirm username pre-filled → log in as `admin` / `admin123` → toggle Offline + Demo 2030 → **Log Out** → log in as Student (verify Admin's Offline/Demo settings do NOT leak to Student).
2. **CCRP vs Reverse Dijkstra (`Demo: 2026 • Fall • Mon (1) • 10:20`):**
   - `M406` under **CCRP (Capacity)**: **`184 s → East Main Exit`** (`North Staircase`).
   - `M406` under **Reverse Dijkstra**: **`114 s → South Emergency Exit`** (`South Staircase`).
3. **2026 → 2030 Growth:** `M404` increases **`193 s (2026) → 200 s (2027) → 219 s (2030)`**; `M406` increases **`184 s → 189 s → 204 s`**.
4. **Queue-Aware Corridors:** `Floor 3 Corridor` = **`134 s`** (CCRP 2026) / **`143 s`** (CCRP 2030) vs **`84 s`** (Reverse Dijkstra); `Floor 4 Corridor` = **`179 s`** / **`196 s`** vs **`102 s`**.
5. **Hazards & Safe Refuge:**
   - `F4 → South Staircase → Uncertain`: amber dashed route on map, `M404 ~212 s`.
   - `F4 → South Staircase → Blocked`: `M404` reroutes via `North Staircase → East Main Exit (~223 s)`.
   - Block **both** `F4` stairs: `M404` / `Floor 4 Corridor` / `M505` display **`SAFE REFUGE`**, while `M303` and `M01` remain evacuable.
6. **5/5 Physical Beacons (`Admin → BLE Test`):** Toggle `Only Kontakt.io Beacons` → verify all 5 beacons (`igAb`, `zvPw7A`, `yC5V`, `0Xhb`, `Aqqw`) show live dBm + `• LDA`, chunks fill `1/6 → 6/6`, and starting a scan with GPS off or toggling Bluetooth off/on triggers the warning banner and auto-recovers on return.

### Online Mode Checklist (FastAPI Server Running on Same Wi-Fi)
1. Start backend on PC: `uvicorn backend.main:app --host 0.0.0.0 --port 8000` (see [`backend/README.md`](../backend/README.md)).
2. Enter `http://<PC_IP>:8000` in `Admin → Settings` → **Apply & Reconnect** → green **`Connected (1 active)`** and **`Central CCRP Routing (Online)`**.
3. Switch classes (`M404`, `Floor 3 Corridor`) → smooth `Calculating optimal route...` transition without Reverse Dijkstra flash.
4. Submit a `Blocked` vote on `Report` → verify Waze quorum status (`1/3 blocked` / `Uncertain` until 3 distinct votes confirm `Blocked`).
5. Enable **Shaking Alert (Phase 1)** → verify full-screen `EARTHQUAKE ALERT • TAKE COVER`, server `/api/v1/health` reports `"frozen": true`, and tapping **Shaking Stopped — Show Route** returns to `Route` with `FROZEN` badge.
6. Stop `uvicorn` (`Ctrl+C`) → verify seamless automatic fallback to **Offline Mode** (on-device CCRP + KNN) with zero crashes.

---

## Troubleshooting

- **Only 1 beacon (`zvPw7A`) appears on Android:** Ensure Android **Location (GPS)** is ON, **Precise Location** is granted, and you installed a clean rebuild (`adb uninstall com.mobile` before `adb install`) so `AndroidManifest.xml`'s `tools:remove="android:usesPermissionFlags"` is active.
- **Phone cannot reach LAN Backend URL:** Confirm phone and PC are on the same Wi-Fi network, use the PC's IPv4 address (`ipconfig` / `ifconfig`, NOT `localhost` or `10.0.2.2`), and allow inbound TCP port `8000` on Windows Defender Firewall (Private networks).
- **Windows Gradle lock when deleting `C:\evac_mobile`:** Run `C:\evac_mobile\android\gradlew.bat --stop`, `adb kill-server`, and `taskkill /F /IM java.exe` from `C:\` before `rmdir /s /q C:\evac_mobile`.
