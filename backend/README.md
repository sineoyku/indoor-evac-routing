# Indoor Evacuation Routing — Central Python Backend (FastAPI)

Lightweight, graph-agnostic central server for the FENG 497 Graduation Project. It connects:

- **Mobile BLE / manual localization** (`presence_store.py`) — unique active-user room counter with 180s TTL
- **Crowdsourced hazard quorum** (`hazard_quorum.py`) — Waze/Google Maps-style majority voting per passage
- **Hybrid Occupancy & Freeze Engine** (`occupancy_engine.py`) — live BLE counts + 2025–2030 Trend-Adjusted KNN (`offline_occupancy_bundle.json`) + earthquake snapshot freeze
- **Capacity-Constrained Route Planner** (`routing/ccrp.py`, imported unmodified)

## Quick Start

Install dependencies (if not already installed):

```bash
pip install -r backend/requirements.txt
```

Run the server from the repository root (`indoor-evac-routing/`):

```bash
uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload
```

Interactive Swagger UI is available at `http://localhost:8000/docs`.

### Swapping the Building Graph

By default, the server loads `data/examples/ornek_kat_grafigi_v2.json`. To plug in the full 6-floor M-Block graph without code changes, set `EVAC_GRAPH_PATH`:

```bash
# PowerShell
$env:EVAC_GRAPH_PATH="data/m_block_graph.json"
uvicorn backend.main:app --host 0.0.0.0 --port 8000
```

## API Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/v1/health` | Server health, active user count, freeze status, active hazard count, loaded graph metadata |
| `POST` | `/api/v1/presence` | Report user room location (`user_id`, `room_id`, `source`, `used_chunks`); deduplicated with 180s TTL |
| `POST` | `/api/v1/report-hazard` | Submit passage vote (`user_id`, `edge_from`, `edge_to`, `state`: `normal` \| `uncertain` \| `blocked`) |
| `GET` | `/api/v1/hazards` | Inspect all passage vote counts and resolved quorum states |
| `GET` | `/api/v1/occupancy` | Merged room occupancy (`term`, `day`, `slot`, `year`, `alpha`, `mode`: `hybrid` \| `live_only` \| `ml_only`) |
| `POST` | `/api/v1/freeze` | Freeze the current occupancy snapshot when earthquake shaking starts |
| `POST` | `/api/v1/unfreeze` | Unfreeze occupancy and resume live/ML updates |
| `GET` | `/api/v1/routes` | Run CCRP across all rooms using current occupancy + voted hazards (`computation_time_ms`, `summary`, `routes`) |
| `GET` | `/api/v1/route/{room_id}` | Single-room mobile-compatible `RouteResult` (`nodeIds`, `steps`, `targetExitLabel`, `unreachable`, `usesUncertainEdge`) |
| `POST` | `/api/v1/reset` | Reset presence, hazard votes, and freeze state (for demos/tests) |

## Running Automated Tests

```bash
pytest backend/test_backend.py -v
```
