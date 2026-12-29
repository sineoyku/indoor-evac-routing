"""Configuration and graph/bundle path resolution for the evacuation backend.

The backend is intentionally graph-agnostic: swapping the illustrative floor
graph (`data/examples/ornek_kat_grafigi_v2.json`) for the full 6-floor
`m_block_graph.json` requires only changing `EVAC_GRAPH_PATH` (or passing
`graph_path` to `create_app`).
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

BACKEND_DIR = Path(__file__).resolve().parent
REPO_ROOT = BACKEND_DIR.parent
PROJECT_ROOT = REPO_ROOT.parent.parent  # .../Proje

DEFAULT_GRAPH_PATH = REPO_ROOT / "data" / "m_block_graph.json"
LEGACY_EXAMPLE_GRAPH_PATH = REPO_ROOT / "data" / "examples" / "ornek_kat_grafigi_v2.json"
LOCAL_BUNDLE_BACKUP_PATH = BACKEND_DIR / "data" / "offline_occupancy_bundle.json"


def resolve_graph_path(graph_path: Optional[str | Path] = None) -> Path:
    """Resolve the active building graph JSON path.

    Priority:
      1. Explicit `graph_path` argument
      2. `EVAC_GRAPH_PATH` or `GRAPH_PATH` environment variable
      3. Default illustrative example graph in the repository
    """
    raw = graph_path or os.getenv("EVAC_GRAPH_PATH") or os.getenv("GRAPH_PATH")
    if raw:
        candidate = Path(raw)
        if not candidate.is_absolute():
            candidate = (REPO_ROOT / candidate).resolve()
        return candidate
    return DEFAULT_GRAPH_PATH


def resolve_occupancy_bundle_path(bundle_path: Optional[str | Path] = None) -> Path:
    """Resolve the 2025-2030 offline KNN occupancy bundle JSON path.

    Priority:
      1. Explicit `bundle_path` argument
      2. `EVAC_OCCUPANCY_BUNDLE_PATH` or `OCCUPANCY_BUNDLE_PATH` env var
      3. `repo/ml_models/classical_models/offline_occupancy_bundle.json`
      4. `Proje/ml_models/classical_models/offline_occupancy_bundle.json`
      5. `backend/data/offline_occupancy_bundle.json` (self-contained backup)
    """
    explicit = (
        bundle_path
        or os.getenv("EVAC_OCCUPANCY_BUNDLE_PATH")
        or os.getenv("OCCUPANCY_BUNDLE_PATH")
    )
    if explicit:
        candidate = Path(explicit)
        if not candidate.is_absolute():
            candidate = (REPO_ROOT / candidate).resolve()
        if candidate.exists():
            return candidate

    candidates = [
        REPO_ROOT / "ml_models" / "classical_models" / "offline_occupancy_bundle.json",
        PROJECT_ROOT / "ml_models" / "classical_models" / "offline_occupancy_bundle.json",
        LOCAL_BUNDLE_BACKUP_PATH,
    ]
    for path in candidates:
        if path.exists():
            return path

    raise FileNotFoundError(
        "offline_occupancy_bundle.json could not be located in any configured path: "
        + ", ".join(str(p) for p in candidates)
    )


@dataclass(frozen=True)
class BackendConfig:
    """Runtime parameters for presence, hazard quorum, occupancy, and routing."""

    graph_path: Path
    occupancy_bundle_path: Path

    # Key for /unfreeze and /reset; both are closed when it is not set
    admin_key: Optional[str] = field(
        default_factory=lambda: os.getenv("EVAC_ADMIN_KEY") or None, repr=False
    )

    # Presence store
    presence_ttl_seconds: int = int(os.getenv("EVAC_PRESENCE_TTL_SECONDS", "180"))

    # A freeze ends by itself after this long
    freeze_ttl_seconds: int = int(os.getenv("EVAC_FREEZE_TTL_SECONDS", "1800"))

    # Waze-style hazard quorum
    hazard_min_block_votes: int = int(os.getenv("EVAC_HAZARD_MIN_BLOCK_VOTES", "3"))
    hazard_block_ratio: float = float(os.getenv("EVAC_HAZARD_BLOCK_RATIO", "0.20"))
    hazard_min_ratio_votes: int = int(os.getenv("EVAC_HAZARD_MIN_RATIO_VOTES", "2"))
    hazard_vote_ttl_seconds: int = int(os.getenv("EVAC_HAZARD_VOTE_TTL_SECONDS", "7200"))

    # Default ML occupancy query parameters
    default_term: str = os.getenv("EVAC_DEFAULT_TERM", "Güz")
    default_day: int = int(os.getenv("EVAC_DEFAULT_DAY", "1"))
    default_slot: str = os.getenv("EVAC_DEFAULT_SLOT", "10:20")
    default_year: int = int(os.getenv("EVAC_DEFAULT_YEAR", "2026"))
    default_alpha: float = float(os.getenv("EVAC_DEFAULT_ALPHA", "0.70"))
    default_role: str = os.getenv("EVAC_DEFAULT_ROLE", "student")

    @classmethod
    def load(
        cls,
        graph_path: Optional[str | Path] = None,
        bundle_path: Optional[str | Path] = None,
        **overrides,
    ) -> "BackendConfig":
        return cls(
            graph_path=resolve_graph_path(graph_path),
            occupancy_bundle_path=resolve_occupancy_bundle_path(bundle_path),
            **overrides,
        )
