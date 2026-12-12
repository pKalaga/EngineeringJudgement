"""Case 002 companion check: real retry loop recovers on attempt 3 and raises when exhausted."""

from __future__ import annotations

import asyncio
import unittest


async def retry_operation(fn, max_attempts: int):
    last_error: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        try:
            return await fn(attempt)
        except Exception as exc:
            last_error = exc
    assert last_error is not None
    raise last_error


class Case002MockHeavyRegressionTests(unittest.TestCase):
    def test_real_retry_loop_recovers_and_raises_when_exhausted(self) -> None:
        async def run() -> None:
            seen = 0

            async def flaky(_attempt: int) -> str:
                nonlocal seen
                seen += 1
                if seen < 3:
                    raise RuntimeError("transient")
                return "recovered"

            result = await retry_operation(flaky, 3)
            self.assertEqual(result, "recovered")
            self.assertEqual(seen, 3)

            failed = 0

            async def always_fails(_attempt: int) -> str:
                nonlocal failed
                failed += 1
                raise RuntimeError("permanent")

            with self.assertRaisesRegex(RuntimeError, "permanent"):
                await retry_operation(always_fails, 2)
            self.assertEqual(failed, 2)

        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
