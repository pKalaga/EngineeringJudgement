import assert from "node:assert/strict";
import test from "node:test";
import { createLatestSearch } from "../../regression/lib/latest-result-wins.mjs";

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test("case 001 companion check: baseline enforces latest-result-wins while faulty variant overwrites with stale data", async () => {
  for (const [fault, expectedQuery] of [["baseline", "abc"], ["stale-overwrite", "ab"]]) {
    const first = deferred();
    const second = deferred();
    const ctrl = createLatestSearch((q) => (q === "ab" ? first.promise : second.promise), { fault });
    const p1 = ctrl.search("ab");
    const p2 = ctrl.search("abc");
    second.resolve(["exact-match"]);
    await p2;
    first.resolve(["broad-stale-1", "broad-stale-2"]);
    await p1;
    assert.equal(ctrl.getState().query, expectedQuery);
  }
});
