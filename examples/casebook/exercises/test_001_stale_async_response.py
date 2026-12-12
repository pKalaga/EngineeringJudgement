"""Case 001 companion check: baseline enforces latest-result-wins while faulty variant overwrites."""

from __future__ import annotations

import asyncio
from pathlib import Path
import sys
import unittest

REGRESSION_ROOT = Path(__file__).resolve().parents[2] / "regression"
if str(REGRESSION_ROOT) not in sys.path:
    sys.path.insert(0, str(REGRESSION_ROOT))

from lib.latest_result_wins import LatestSearch


class Case001StaleAsyncResponseTests(unittest.TestCase):
    def test_baseline_enforces_latest_result_wins_while_fault_overwrites(self) -> None:
        async def run() -> None:
            loop = asyncio.get_running_loop()
            for fault, expected_query in (("baseline", "abc"), ("stale-overwrite", "ab")):
                first: asyncio.Future[list[str]] = loop.create_future()
                second: asyncio.Future[list[str]] = loop.create_future()

                async def fetcher(query: str) -> list[str]:
                    return await (first if query == "ab" else second)

                ctrl = LatestSearch(fetcher, fault=fault)
                p1 = asyncio.create_task(ctrl.search("ab"))
                p2 = asyncio.create_task(ctrl.search("abc"))
                await asyncio.sleep(0)
                second.set_result(["exact-match"])
                await p2
                first.set_result(["broad-stale-1", "broad-stale-2"])
                await p1
                state = ctrl.get_state()
                assert state is not None
                self.assertEqual(state["query"], expected_query)

        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
