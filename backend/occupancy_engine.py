"""Hybrid occupancy merger (live BLE + 2025-2030 Trend-Adjusted KNN) and freeze engine.

Combines real-time user presence counts from `PresenceStore` with offline
2025-2030 KNN predictions loaded from `offline_occupancy_bundle.json`:

    rawYear = min(cap, max(0, round(raw * (1 + annual_growth_rate)^(year - base_year))))
    count   = min(cap, max(0, round(rawYear * alpha)))

In hybrid mode each room uses the larger of its live count and its prediction.

During an earthquake (`freeze()`), the current occupancy table is frozen so that
ongoing evacuee movement out of rooms does not destabilize the active plan.
"""

from __future__ import annotations

import copy
import json
import math
import threading
import time
from pathlib import Path
from typing import Callable, Dict, Iterable, Literal, Optional

OccupancyMode = Literal["hybrid", "live_only", "ml_only"]
VALID_MODES = ("hybrid", "live_only", "ml_only")

TERM_NORMALIZATION = {
    "güz": "Güz",
    "guz": "Güz",
    "fall": "Güz",
    "bahar": "Bahar",
    "spring": "Bahar",
    "yaz": "Yaz",
    "summer": "Yaz",
}


def _round_half_up(value: float) -> int:
    """Match JS `Math.round` for non-negative values used in the KNN bundle."""
    return int(math.floor(value + 0.5))


class OccupancyEngine:
    """Merges live BLE presence with Trend-Adjusted KNN predictions & supports freeze."""

    def __init__(
        self,
        bundle_path: str | Path,
        clock: Callable[[], float] = time.time,
        freeze_ttl_seconds: float = 1800,
    ) -> None:
        self.bundle_path = Path(bundle_path)
        self._clock = clock
        self.freeze_ttl_seconds = freeze_ttl_seconds
        self._lock = threading.RLock()

        with self.bundle_path.open("r", encoding="utf-8") as f:
            self._bundle = json.load(f)

        self.base_year: int = int(self._bundle.get("base_year", 2024))
        self.annual_growth_rate: float = float(
            self._bundle.get("annual_growth_rate", 0.047)
        )
        self.default_alpha: float = float(self._bundle.get("default_alpha", 0.70))
        self.slots: list[str] = list(self._bundle.get("slots", []))
        self.slot_minutes: list[int] = list(self._bundle.get("slot_minutes", []))
        self.room_capacities: Dict[str, int] = {
            k: int(v) for k, v in self._bundle.get("room_capacities", {}).items()
        }
        self.schedule: Dict[str, Dict[str, dict]] = self._bundle.get("schedule", {})
        self.model_name: str = str(self._bundle.get("model", "KNeighborsRegressor"))

        self._frozen: bool = False
        self._frozen_at: Optional[float] = None
        self._freeze_expires_at: Optional[float] = None
        self._frozen_snapshot: Optional[dict] = None

    @property
    def is_frozen(self) -> bool:
        with self._lock:
            return self._frozen

    @property
    def frozen_at(self) -> Optional[float]:
        with self._lock:
            return self._frozen_at

    def _normalize_term(self, term: str) -> str:
        cleaned = term.strip()
        if cleaned in self._bundle.get("terms", ["Güz", "Bahar", "Yaz"]):
            return cleaned
        return TERM_NORMALIZATION.get(cleaned.lower(), cleaned)

    def _resolve_slot(self, slot: str) -> str:
        cleaned = slot.strip()
        if cleaned in self.slots or not self.slots:
            return cleaned
        # Fallback: pick nearest slot by HH:MM distance
        try:
            hh, mm = cleaned.split(":")
            target_min = int(hh) * 60 + int(mm)
            if self.slot_minutes and len(self.slot_minutes) == len(self.slots):
                best_idx = min(
                    range(len(self.slots)),
                    key=lambda i: abs(self.slot_minutes[i] - target_min),
                )
                return self.slots[best_idx]
        except ValueError:
            pass
        return self.slots[0]

    def predict_room_knn(
        self,
        room_id: str,
        term: str = "Güz",
        day: int = 1,
        slot: str = "10:20",
        year: int = 2026,
        alpha: float = 0.70,
        fallback_capacity: Optional[int] = None,
    ) -> dict:
        """Compute Trend-Adjusted KNN prediction for a single room."""
        norm_term = self._normalize_term(term)
        norm_slot = self._resolve_slot(slot)
        schedule_key = f"{norm_term}_{day}_{norm_slot}"
        slot_entries = self.schedule.get(schedule_key, {})
        entry = slot_entries.get(room_id)

        cap = self.room_capacities.get(room_id)
        if cap is None:
            cap = fallback_capacity if fallback_capacity is not None else 50

        if entry is None:
            return {
                "count": 0,
                "raw_2024": 0,
                "raw_year": 0,
                "confidence": 0.0,
                "capacity": cap,
                "schedule_key": schedule_key,
                "in_bundle": False,
            }

        raw = float(entry.get("raw", 0))
        conf = float(entry.get("conf", 0.0))
        years_delta = max(0, int(year) - self.base_year)
        growth_multiplier = (1.0 + self.annual_growth_rate) ** years_delta

        raw_year = min(cap, max(0, _round_half_up(raw * growth_multiplier)))
        clamped_alpha = max(0.0, float(alpha))
        count = min(cap, max(0, _round_half_up(raw_year * clamped_alpha)))

        return {
            "count": count,
            "raw_2024": int(round(raw)),
            "raw_year": raw_year,
            "confidence": round(conf, 3),
            "capacity": cap,
            "schedule_key": schedule_key,
            "in_bundle": True,
        }

    def _compute_occupancy(
        self,
        live_counts: Dict[str, int],
        graph_rooms: Optional[Dict[str, int]] = None,
        term: str = "Güz",
        day: int = 1,
        slot: str = "10:20",
        year: int = 2026,
        alpha: float = 0.70,
        mode: str = "hybrid",
        include_all_bundle_rooms: bool = False,
    ) -> dict:
        if mode not in VALID_MODES:
            raise ValueError(f"Invalid occupancy mode {mode!r}; expected one of {VALID_MODES}")

        norm_term = self._normalize_term(term)
        norm_slot = self._resolve_slot(slot)
        graph_rooms = graph_rooms or {}

        # Determine target room universe (graph-agnostic)
        room_ids: list[str] = []
        seen = set()

        def _add_rooms(ids: Iterable[str]) -> None:
            for rid in ids:
                if rid not in seen:
                    seen.add(rid)
                    room_ids.append(rid)

        if graph_rooms:
            _add_rooms(sorted(graph_rooms.keys()))
        if include_all_bundle_rooms or not graph_rooms:
            _add_rooms(sorted(self.room_capacities.keys()))
        # Also include any room that has live BLE users (even if outside loaded floor graph)
        _add_rooms(sorted(live_counts.keys()))

        rooms_out: Dict[str, dict] = {}
        total_occupancy = 0

        for rid in room_ids:
            live_n = int(live_counts.get(rid, 0))
            graph_cap = graph_rooms.get(rid)
            knn = self.predict_room_knn(
                room_id=rid,
                term=norm_term,
                day=day,
                slot=norm_slot,
                year=year,
                alpha=alpha,
                fallback_capacity=graph_cap,
            )

            if mode == "live_only":
                count = live_n
                source = "live_ble" if live_n > 0 else "empty"
            elif mode == "ml_only":
                count = knn["count"]
                source = "knn_ml_fallback" if knn["in_bundle"] else "empty"
            else:  # hybrid
                # Not everyone has the app open, so a few live users must not
                # replace a larger estimate
                if live_n > 0 and live_n >= knn["count"]:
                    count = live_n
                    source = "live_ble"
                else:
                    count = knn["count"]
                    source = "knn_ml_fallback" if knn["in_bundle"] else "empty"

            total_occupancy += count
            rooms_out[rid] = {
                "count": count,
                "source": source,
                "live_count": live_n,
                "ml_estimate": knn["count"],
                "raw_2024": knn["raw_2024"],
                "raw_year": knn["raw_year"],
                "confidence": 1.0 if source == "live_ble" else knn["confidence"],
                "capacity": knn["capacity"],
                "in_graph": rid in graph_rooms if graph_rooms else True,
            }

        return {
            "frozen": False,
            "frozen_at": None,
            "mode": mode,
            "model": self.model_name,
            "params": {
                "term": norm_term,
                "day": day,
                "slot": norm_slot,
                "year": year,
                "alpha": alpha,
                "base_year": self.base_year,
                "annual_growth_rate": self.annual_growth_rate,
            },
            "total_occupancy": total_occupancy,
            "live_active_users": sum(live_counts.values()),
            "rooms": rooms_out,
        }

    def get_occupancy(
        self,
        live_counts: Dict[str, int],
        graph_rooms: Optional[Dict[str, int]] = None,
        term: str = "Güz",
        day: int = 1,
        slot: str = "10:20",
        year: int = 2026,
        alpha: float = 0.70,
        mode: str = "hybrid",
        include_all_bundle_rooms: bool = False,
    ) -> dict:
        """Return frozen snapshot if frozen, otherwise compute live/ML occupancy."""
        with self._lock:
            if self._frozen and self._frozen_snapshot is not None:
                return copy.deepcopy(self._frozen_snapshot)

        return self._compute_occupancy(
            live_counts=live_counts,
            graph_rooms=graph_rooms,
            term=term,
            day=day,
            slot=slot,
            year=year,
            alpha=alpha,
            mode=mode,
            include_all_bundle_rooms=include_all_bundle_rooms,
        )

    def freeze(
        self,
        live_counts: Dict[str, int],
        graph_rooms: Optional[Dict[str, int]] = None,
        term: str = "Güz",
        day: int = 1,
        slot: str = "10:20",
        year: int = 2026,
        alpha: float = 0.70,
        mode: str = "hybrid",
        include_all_bundle_rooms: bool = False,
    ) -> dict:
        """Freeze the current occupancy table (e.g., when earthquake shaking starts)."""
        with self._lock:
            snapshot = self._compute_occupancy(
                live_counts=live_counts,
                graph_rooms=graph_rooms,
                term=term,
                day=day,
                slot=slot,
                year=year,
                alpha=alpha,
                mode=mode,
                include_all_bundle_rooms=include_all_bundle_rooms,
            )
            ts = self._clock()
            snapshot["frozen"] = True
            snapshot["frozen_at"] = ts
            if not self._frozen:
                # Freezing again must not extend the time limit
                self._freeze_expires_at = ts + self.freeze_ttl_seconds
            self._frozen = True
            self._frozen_at = ts
            self._frozen_snapshot = copy.deepcopy(snapshot)
            return snapshot

    def unfreeze(self) -> dict:
        """Unfreeze occupancy so dynamic live/ML calculation resumes."""
        with self._lock:
            was_frozen = self._frozen
            self._frozen = False
            self._frozen_at = None
            self._freeze_expires_at = None
            self._frozen_snapshot = None
            return {
                "frozen": False,
                "was_frozen": was_frozen,
            }

    def is_freeze_expired(self) -> bool:
        """True while a freeze is still active but past its time limit."""
        with self._lock:
            return (
                self._freeze_expires_at is not None
                and self._clock() >= self._freeze_expires_at
            )
