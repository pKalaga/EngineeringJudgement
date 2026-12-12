"""Synthetic single-flight submit guard preventing duplicate concurrent mutations."""

from __future__ import annotations

from typing import Any, Awaitable, Callable


class SingleFlightSubmit:
    """Blocks concurrent duplicate submits unless fault='double-submit' is active."""

    def __init__(
        self,
        submit_fn: Callable[[str], Awaitable[str]],
        *,
        fault: str = "baseline",
    ) -> None:
        self._submit_fn = submit_fn
        self._fault = fault
        self._in_flight = False

    def is_busy(self) -> bool:
        return self._in_flight

    async def submit(self, payload: str) -> dict[str, Any]:
        if self._fault != "double-submit" and self._in_flight:
            return {"accepted": False, "reason": "already_in_flight"}
        self._in_flight = True
        try:
            value = await self._submit_fn(payload)
            return {"accepted": True, "value": value}
        finally:
            self._in_flight = False
