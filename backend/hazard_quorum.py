"""Waze / Google Maps-style quorum voting for passage and staircase hazards.

Key guarantees:
  - One active vote per `(user_id, canonical_edge)` to prevent spam.
  - A vote stops counting `vote_ttl_seconds` (default 2 hours) after it was cast.
  - Bidirectional consistency: `(u, v)` and `(v, u)` share votes and resolved state.
  - Parametric quorum thresholds:
      * `blocked` if `blocked_votes >= min_block_votes` (default 3)
        OR (`active_users > 0` and `blocked_votes >= min_ratio_votes` (default 2)
        and `blocked_votes / active_users >= block_ratio` (default 0.20)).
      * `uncertain` if `blocked_votes` is below block threshold (e.g. 1-2) or
        any `uncertain` vote exists without a `normal` majority.
      * `normal` if `normal` votes hold a strict majority (or no hazard votes exist).
"""

from __future__ import annotations

import threading
import time
from typing import Callable, Dict, List, Literal, Optional, Tuple

EdgeState = Literal["normal", "uncertain", "blocked"]
VALID_STATES = ("normal", "uncertain", "blocked")

MIN_BLOCK_VOTES = 3
BLOCK_RATIO = 0.20
MIN_RATIO_VOTES = 2
VOTE_TTL_SECONDS = 7200


def canonical_edge(edge_from: str, edge_to: str) -> Tuple[str, str]:
    """Canonical undirected edge key so (u, v) and (v, u) share votes."""
    return (edge_from, edge_to) if edge_from <= edge_to else (edge_to, edge_from)


class HazardQuorum:
    """Thread-safe crowdsourced passage-state voting engine."""

    def __init__(
        self,
        min_block_votes: int = MIN_BLOCK_VOTES,
        block_ratio: float = BLOCK_RATIO,
        min_ratio_votes: int = MIN_RATIO_VOTES,
        clock: Callable[[], float] = time.time,
        vote_ttl_seconds: float = VOTE_TTL_SECONDS,
    ) -> None:
        self.min_block_votes = min_block_votes
        self.block_ratio = block_ratio
        self.min_ratio_votes = min_ratio_votes
        self.vote_ttl_seconds = vote_ttl_seconds
        self._clock = clock
        self._lock = threading.RLock()
        # canonical_edge -> {user_id: (state, timestamp)}
        self._votes: Dict[Tuple[str, str], Dict[str, Tuple[str, float]]] = {}

    def _resolve_votes(
        self,
        votes_by_user: Dict[str, Tuple[str, float]],
        active_users: int,
    ) -> Tuple[str, Dict[str, int]]:
        counts = {"normal": 0, "uncertain": 0, "blocked": 0}
        for state, _ in votes_by_user.values():
            if state in counts:
                counts[state] += 1

        n_normal = counts["normal"]
        n_uncertain = counts["uncertain"]
        n_blocked = counts["blocked"]
        total = n_normal + n_uncertain + n_blocked

        if total == 0:
            return "normal", counts

        # Strict majority of "normal" votes re-opens / clears the passage.
        if n_normal > (n_blocked + n_uncertain):
            return "normal", counts

        # Definite block by absolute count OR active-user ratio (min 2 votes).
        ratio_triggered = (
            active_users > 0
            and n_blocked >= self.min_ratio_votes
            and (n_blocked / active_users) >= self.block_ratio
        )
        if n_blocked >= self.min_block_votes or ratio_triggered:
            return "blocked", counts

        # Partial block reports (1..min_block_votes-1) or uncertain votes -> yellow warning.
        if n_blocked > 0 or n_uncertain > 0:
            return "uncertain", counts

        return "normal", counts

    def report_hazard(
        self,
        user_id: str,
        edge_from: str,
        edge_to: str,
        state: str,
        active_users: int = 0,
        now: Optional[float] = None,
    ) -> dict:
        """Record or update a single user's vote for passage `(edge_from, edge_to)`.

        `now` is when the vote was cast. It never replaces a newer vote by the same user.
        """
        if state not in VALID_STATES:
            raise ValueError(f"Invalid hazard state {state!r}; expected one of {VALID_STATES}")
        if not edge_from or not edge_to or edge_from == edge_to:
            raise ValueError("edge_from and edge_to must be distinct non-empty node IDs")

        key = canonical_edge(edge_from, edge_to)
        ts = self._clock() if now is None else now

        with self._lock:
            edge_votes = self._votes.setdefault(key, {})
            previous_effective_state, _ = self._resolve_votes(edge_votes, active_users)
            previous_vote, previous_ts = edge_votes.get(user_id, (None, None))
            if previous_ts is None or ts >= previous_ts:
                edge_votes[user_id] = (state, ts)
            resolved_state, counts = self._resolve_votes(edge_votes, active_users)

            return {
                "edge": [key[0], key[1]],
                "reported_edge": [edge_from, edge_to],
                "user_id": user_id,
                "user_vote": edge_votes[user_id][0],
                "previous_user_vote": previous_vote,
                "previous_effective_state": previous_effective_state,
                "effective_state": resolved_state,
                "votes": {
                    **counts,
                    "total": sum(counts.values()),
                },
                "quorum": {
                    "min_block_votes": self.min_block_votes,
                    "block_ratio": self.block_ratio,
                    "min_ratio_votes": self.min_ratio_votes,
                    "active_users": active_users,
                },
            }

    def get_edge_state(
        self,
        edge_from: str,
        edge_to: str,
        active_users: int = 0,
    ) -> str:
        """Return resolved state for `(edge_from, edge_to)` (symmetric)."""
        key = canonical_edge(edge_from, edge_to)
        with self._lock:
            edge_votes = self._votes.get(key)
            if not edge_votes:
                return "normal"
            resolved, _ = self._resolve_votes(edge_votes, active_users)
            return resolved

    def get_edge_states(self, active_users: int = 0) -> Dict[Tuple[str, str], str]:
        """Return `{(u, v): state, (v, u): state}` for all non-normal passages.

        Directly compatible with `routing.ccrp.apply_context(G, states=...)`.
        """
        states: Dict[Tuple[str, str], str] = {}
        with self._lock:
            for (u, v), edge_votes in self._votes.items():
                resolved, _ = self._resolve_votes(edge_votes, active_users)
                if resolved != "normal":
                    states[(u, v)] = resolved
                    states[(v, u)] = resolved
        return states

    def get_all_hazards(self, active_users: int = 0) -> List[dict]:
        """Return detailed vote breakdown and resolved state for all voted edges."""
        results: List[dict] = []
        with self._lock:
            for (u, v), edge_votes in sorted(self._votes.items()):
                resolved, counts = self._resolve_votes(edge_votes, active_users)
                results.append(
                    {
                        "edge": [u, v],
                        "effective_state": resolved,
                        "votes": {
                            **counts,
                            "total": sum(counts.values()),
                        },
                    }
                )
        return results

    def get_active_hazard_count(self, active_users: int = 0) -> int:
        """Count distinct undirected passages currently in `uncertain` or `blocked`."""
        with self._lock:
            count = 0
            for edge_votes in self._votes.values():
                resolved, _ = self._resolve_votes(edge_votes, active_users)
                if resolved != "normal":
                    count += 1
            return count

    def remove_expired_votes(self) -> bool:
        """Drop votes past their time limit. Returns True if any were dropped."""
        with self._lock:
            oldest_valid = self._clock() - self.vote_ttl_seconds
            removed = False
            for key, edge_votes in list(self._votes.items()):
                valid = {
                    user_id: vote
                    for user_id, vote in edge_votes.items()
                    if vote[1] > oldest_valid
                }
                if len(valid) == len(edge_votes):
                    continue
                removed = True
                if valid:
                    self._votes[key] = valid
                else:
                    del self._votes[key]
            return removed

    def clear(self) -> None:
        """Reset all hazard votes."""
        with self._lock:
            self._votes.clear()
