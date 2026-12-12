"""Behavior-first tests for the synthetic regression lab."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
import sys
import unittest

LAB_ROOT = Path(__file__).resolve().parents[1]
if str(LAB_ROOT) not in sys.path:
    sys.path.insert(0, str(LAB_ROOT))

from lib.duplicate_action_guard import SingleFlightSubmit
from lib.latest_result_wins import LatestSearch
from lib.subscription_cleanup import EventBridge, EventBus

ACTIVE_FAULT = os.environ.get("REGRESSION_FAULT", "baseline")


class BehaviorRegressionTests(unittest.TestCase):
    def test_latest_result_wins_ignores_slower_earlier_response(self) -> None:
        async def run() -> None:
            loop = asyncio.get_running_loop()
            first: asyncio.Future[list[str]] = loop.create_future()
            second: asyncio.Future[list[str]] = loop.create_future()

            async def fetcher(query: str) -> list[str]:
                return await (first if query == "a" else second)

            controller = LatestSearch(fetcher, fault=ACTIVE_FAULT)
            req_a = asyncio.create_task(controller.search("a"))
            req_b = asyncio.create_task(controller.search("b"))
            await asyncio.sleep(0)

            second.set_result(["newest"])
            await req_b
            self.assertEqual(controller.get_state(), {"query": "b", "items": ["newest"]})

            first.set_result(["stale"])
            await req_a
            self.assertEqual(controller.get_state(), {"query": "b", "items": ["newest"]})

        asyncio.run(run())

    def test_duplicate_action_guard_rejects_concurrent_second_submit(self) -> None:
        async def run() -> None:
            loop = asyncio.get_running_loop()
            gate: asyncio.Future[None] = loop.create_future()
            calls: list[str] = []

            async def submit_fn(payload: str) -> str:
                calls.append(payload)
                if len(calls) == 1:
                    await gate
                return f"saved:{payload}"

            controller = SingleFlightSubmit(submit_fn, fault=ACTIVE_FAULT)
            first_call = asyncio.create_task(controller.submit("order-1"))
            await asyncio.sleep(0)
            second_call = await controller.submit("order-1")

            self.assertEqual(second_call, {"accepted": False, "reason": "already_in_flight"})
            self.assertEqual(calls, ["order-1"])

            gate.set_result(None)
            self.assertEqual(await first_call, {"accepted": True, "value": "saved:order-1"})
            self.assertFalse(controller.is_busy())

            next_call = await controller.submit("order-2")
            self.assertEqual(next_call, {"accepted": True, "value": "saved:order-2"})
            self.assertEqual(calls, ["order-1", "order-2"])

        asyncio.run(run())

    def test_subscription_cleanup_detaches_handler_on_dispose(self) -> None:
        bus = EventBus()
        received: list[str] = []
        bridge = EventBridge(bus, received.append, fault=ACTIVE_FAULT)

        bus.emit("update", "before-dispose")
        self.assertEqual(received, ["before-dispose"])

        bridge.dispose()
        bus.emit("update", "after-dispose")

        self.assertEqual(received, ["before-dispose"])
        self.assertEqual(bus.listener_count("update"), 0)


if __name__ == "__main__":
    unittest.main()
