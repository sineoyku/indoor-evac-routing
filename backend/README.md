# M Block Indoor Evacuation — Central Python Backend (FastAPI)

Lightweight, graph-agnostic central server connecting the React Native mobile app with real-time presence tracking, Waze-style hazard consensus, 2025–2030 Trend-Adjusted KNN occupancy forecasting, and Capacity-Constrained Route Planning (CCRP).

## Core Components

- **Building Graph (`data/m_block_graph.json`, default):** Full 6-floor M Block graph (Floors 0–5, 35 classrooms, 6 floor corridors, 2 main exits `EXIT_MAIN` & `EXIT_SOUTH`, 146 nodes, 334 directed edges). Swappable via `EVAC_GRAPH_PATH`.
- **Presence Store (`presence_store.py`):** Deduplicated active-user room counter per `user_id` with `180 s` TTL.
- **Hazard Quorum (`hazard_quorum.py`):** Waze-style majority voting per undirected passage (`3+` blocked votes or `>= 20%` with min `2` votes; 1–2 unconfirmed votes mark the passage `uncertain`; atomic `previous_effective_state` tracking). Each vote expires after 2 hours (`EVAC_HAZARD_VOTE_TTL_SECONDS`, default `7200`); voting again renews it.
- **Hybrid Occupancy & Freeze Engine (`occupancy_engine.py`):** Merges live BLE presence with `backend/data/offline_occupancy_bundle.json` (2025–2030 Trend-Adjusted KNN, `g = +4.70%/year`, `alpha = 0.70`), using the larger of the two for each room, and freezes the building snapshot during earthquake shaking. A freeze ends by itself after 30 minutes (`EVAC_FREEZE_TTL_SECONDS`, default `1800`); freezing again does not extend it.
- **Event-Driven CCRP Cache & Virtual Corridor Probes (`main.py` + `routing/ccrp.py`):**
  - Imports and calls `routing/ccrp.py` directly.
  - Caches building-wide CCRP plans in RAM (`CACHE_TTL_SECONDS = 60 s`) keyed by `state_version` (invalidated only when effective hazards, live room counts, or freeze state actually change; pre-computed immediately on `/api/v1/freeze`).
  - Injects zero-mass virtual probes (`1e-5`) for canonical floor corridors (`c0_2`, `c1_3`, `c2_3`, `c3_3`, `KOR`, `c5_3`) and unoccupied rooms so they receive realistic, queue-aware CCRP routes without distorting building totals.

---

## Quick Start

### 1. Install Dependencies
```bash
pip install -r backend/requirements.txt
```

### 2. Run the Server (from Repository Root `indoor-evac-routing/`)
```bash
uvicorn backend.main:app --host 0.0.0.0 --port 8000
```
*(Add `--reload` during local development.)*

- Interactive Swagger UI: `http://localhost:8000/docs`
- Health Check: `http://localhost:8000/api/v1/health`

### 3. Connecting a Physical Phone Over Wi-Fi LAN
1. Connect your PC and phone to the **same Wi-Fi network**.
2. Find your PC's local IPv4 address (`ipconfig` on Windows, `ifconfig` / `ip addr` on macOS/Linux — e.g., `192.168.1.35`).
3. Ensure Windows Defender Firewall allows inbound connections on TCP port `8000` (Private networks).
4. In the mobile app, open **Admin → Settings → Backend URL**, enter `http://192.168.1.35:8000`, and tap **Apply & Reconnect**.

### 4. Using Another Building Graph (Optional)
By default, `backend/config.py` loads `data/m_block_graph.json`. To run the same backend with another building's NetworkX JSON graph, set `EVAC_GRAPH_PATH` to your own file path before starting `uvicorn`:

```powershell
# PowerShell (replace with the path to your own graph JSON file)
$env:EVAC_GRAPH_PATH="<path-to-building-graph.json>"
uvicorn backend.main:app --host 0.0.0.0 --port 8000
```

### 5. Admin Key for `/unfreeze` and `/reset` (Optional)
Both endpoints return HTTP 403 unless the server is started with `EVAC_ADMIN_KEY` and the request sends the same value. Choose your own key and never commit it.

```bash
# macOS / Linux (PowerShell: $env:EVAC_ADMIN_KEY="<your-key>")
EVAC_ADMIN_KEY="<your-key>" uvicorn backend.main:app --host 0.0.0.0 --port 8000

curl -X POST -H "X-Admin-Key: <your-key>" http://localhost:8000/api/v1/reset
```

---

## API Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/v1/health` | Server health, active user count, freeze status, active hazards, and loaded graph metadata |
| `POST` | `/api/v1/presence` | Report user location (`user_id`, `room_id`, `source`, `used_chunks`); deduplicated with `180 s` TTL |
| `POST` | `/api/v1/report-hazard` | Submit passage vote (`user_id`, `edge_from`, `edge_to`, `state`: `normal` \| `uncertain` \| `blocked`); optional `reported_at` (Unix time) for votes made offline; rejects nonexistent graph edges and future or expired times with HTTP 400 |
| `GET` | `/api/v1/hazards` | Inspect all passage vote breakdowns and resolved quorum states |
| `GET` | `/api/v1/occupancy` | Merged room occupancy (`term`, `day`, `slot`, `year`, `alpha`, `mode`: `hybrid` \| `live_only` \| `ml_only`) |
| `POST` | `/api/v1/freeze` | Freeze occupancy snapshot when shaking starts and pre-compute frozen CCRP cache |
| `POST` | `/api/v1/unfreeze` | Unfreeze occupancy and resume dynamic live/ML updates; needs the `X-Admin-Key` header |
| `GET` | `/api/v1/routes` | Building-wide CCRP routes for all 35 classrooms (`cache_hit`, `computation_time_ms`, `summary`, `routes`) |
| `GET` | `/api/v1/route/{room_id}` | Single-room/corridor mobile-compatible `RouteResult` (supports all 35 classes, 6 floor corridors, exit fast-path `0 s`, and Safe Refuge Area fallback) |
| `POST` | `/api/v1/reset` | Reset presence, hazard votes, freeze state, and route cache (for demos/tests); needs the `X-Admin-Key` header |

---

## Automated Test Suite (13 Tests)

Run from the repository root:
```bash
pytest backend/test_backend.py -v
```

Coverage includes:
1. 50-student presence deduplication, room switching, and 180 s TTL expiry
2. Waze hazard quorum, anti-spam, bidirectional edges, CCRP rerouting & recovery
3. Small-crowd ratio-based Waze quorum (`>= 20%` with min `2` votes)
4. Graceful Safe Refuge Area fallback (`unreachable: true`, HTTP 200) when exits are blocked
5. 2025–2030 Trend-Adjusted KNN (`2026` vs `2027`, `alpha = 0.70` vs `1.00`, hybrid mode)
6. Earthquake `freeze` / `unfreeze` snapshot protection
7. Full 6-floor M Block (`m_block_graph.json`, 35 classes + `KOR`) CCRP & multi-floor Waze rerouting
8. Exit node presence/route safety (`0 s`, never HTTP 500)
9. Nonexistent graph edge rejection (`HTTP 400`)
10. Event-driven CCRP RAM cache hit/invalidation behavior
11. Frozen-mode ratio-block preservation after TTL expiry & cross-parameter cache hits
12. Atomic `previous_effective_state` transitions in `report-hazard`
13. Corridor & empty-room zero-mass virtual probe (`1e-5`) queue awareness and non-distortion
