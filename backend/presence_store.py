"""Active user room-presence tracker with deduplication and TTL expiration.

Each `user_id` is counted at most once across the entire building. Moving to a
new room automatically decrements the previous room and increments the new one.
Users who stop sending heartbeats for `TTL_SECONDS` (default: 180s) are pruned.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from typing import Callable, Dict, List, Optional

TTL_SECONDS = 180


@dataclass
class PresenceRecord:
    user_id: str
    room_id: str
    source: str
    used_chunks: Optional[int]
    updated_at: float


class PresenceStore:
    """Thread-safe in-memory active user location counter."""

    def __init__(
        self,
        ttl_seconds: int = TTL_SECONDS,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.ttl_seconds = ttl_seconds
        self._clock = clock
        self._lock = threading.RLock()
        self._users: Dict[str, PresenceRecord] = {}

    def _now(self, now: Optional[float] = None) -> float:
        return self._clock() if now is None else now

    def purge_expired(self, now: Optional[float] = None) -> int:
        """Remove users whose last update is older than `ttl_seconds`."""
        current = self._now(now)
        with self._lock:
            expired_ids = [
                uid
                for uid, rec in self._users.items()
                if (current - rec.updated_at) > self.ttl_seconds
            ]
            for uid in expired_ids:
                del self._users[uid]
            return len(expired_ids)

    def update_presence(
        self,
        user_id: str,
        room_id: str,
        source: str = "on-device-ble",
        used_chunks: Optional[int] = None,
        now: Optional[float] = None,
    ) -> dict:
        """Register or move a user to `room_id`, preventing double counting."""
        current = self._now(now)
        with self._lock:
            self.purge_expired(current)
            prev = self._users.get(user_id)
            previous_room_id = prev.room_id if prev is not None else None
            self._users[user_id] = PresenceRecord(
                user_id=user_id,
                room_id=room_id,
                source=source,
                used_chunks=used_chunks,
                updated_at=current,
            )
            counts = self.get_live_counts(current)
            return {
                "user_id": user_id,
                "room_id": room_id,
                "previous_room_id": previous_room_id,
                "moved": previous_room_id is not None and previous_room_id != room_id,
                "source": source,
                "used_chunks": used_chunks,
                "updated_at": current,
                "room_active_count": counts.get(room_id, 0),
                "total_active_users": len(self._users),
            }

    def remove_user(self, user_id: str, now: Optional[float] = None) -> bool:
        """Explicitly remove a user (e.g., user exited the building)."""
        current = self._now(now)
        with self._lock:
            self.purge_expired(current)
            return self._users.pop(user_id, None) is not None

    def get_live_counts(self, now: Optional[float] = None) -> Dict[str, int]:
        """Return `{room_id: active_user_count}` after pruning expired records."""
        current = self._now(now)
        with self._lock:
            self.purge_expired(current)
            counts: Dict[str, int] = {}
            for rec in self._users.values():
                counts[rec.room_id] = counts.get(rec.room_id, 0) + 1
            return counts

    def get_total_active_users(self, now: Optional[float] = None) -> int:
        """Return total number of unique active users across all rooms."""
        current = self._now(now)
        with self._lock:
            self.purge_expired(current)
            return len(self._users)

    def get_active_users(self, now: Optional[float] = None) -> List[dict]:
        """Return active presence records for diagnostics."""
        current = self._now(now)
        with self._lock:
            self.purge_expired(current)
            return [
                {
                    "user_id": rec.user_id,
                    "room_id": rec.room_id,
                    "source": rec.source,
                    "used_chunks": rec.used_chunks,
                    "updated_at": rec.updated_at,
                }
                for rec in self._users.values()
            ]

    def clear(self) -> None:
        """Reset all active user records."""
        with self._lock:
            self._users.clear()
