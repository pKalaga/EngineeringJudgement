"""Synthetic async search controller demonstrating latest-result-wins ordering."""

from __future__ import annotations

from typing import Any, Awaitable, Callable


class LatestSearch:
    """Drops stale out-of-order responses unless fault='stale-overwrite' is active."""

    def __init__(
        self,
        fetcher: Callable[[str], Awaitable[list[str]]],
        *,
        fault: str = "baseline",
    ) -> None:
        self._fetcher = fetcher
        self._fault = fault
        self._latest_id = 0
        self._current: dict[str, Any] | None = None

    def get_state(self) -> dict[str, Any] | None:
        return self._current

    async def search(self, query: str) -> dict[str, Any] | None:
        self._latest_id += 1
        request_id = self._latest_id
        items = await self._fetcher(query)
        if self._fault == "stale-overwrite" or request_id == self._latest_id:
            self._current = {"query": query, "items": items}
        return self._current
