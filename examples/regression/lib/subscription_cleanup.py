"""Synthetic event subscription wrapper demonstrating deterministic cleanup."""

from __future__ import annotations

from typing import Any, Callable


class EventBus:
    def __init__(self) -> None:
        self._listeners: dict[str, list[Callable[[Any], None]]] = {}

    def on(self, event: str, handler: Callable[[Any], None]) -> None:
        self._listeners.setdefault(event, []).append(handler)

    def off(self, event: str, handler: Callable[[Any], None]) -> None:
        handlers = self._listeners.get(event, [])
        if handler in handlers:
            handlers.remove(handler)

    def emit(self, event: str, payload: Any) -> None:
        for handler in list(self._listeners.get(event, [])):
            handler(payload)

    def listener_count(self, event: str) -> int:
        return len(self._listeners.get(event, []))


class EventBridge:
    """Detaches listener on dispose unless fault='leaked-listener' is active."""

    def __init__(
        self,
        bus: EventBus,
        on_message: Callable[[Any], None],
        *,
        fault: str = "baseline",
    ) -> None:
        self._bus = bus
        self._fault = fault
        self._disposed = False
        self._handler = on_message
        self._bus.on("update", self._handler)

    def is_disposed(self) -> bool:
        return self._disposed

    def dispose(self) -> None:
        if self._disposed:
            return
        self._disposed = True
        if self._fault != "leaked-listener":
            self._bus.off("update", self._handler)
