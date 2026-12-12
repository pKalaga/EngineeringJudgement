import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createSingleFlightSubmit } from "../lib/duplicate-action-guard.mjs";
import { createLatestSearch } from "../lib/latest-result-wins.mjs";
import { createEventBridge } from "../lib/subscription-cleanup.mjs";

const activeFault = process.env.REGRESSION_FAULT || "baseline";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, reject, resolve };
}

test("latest-result-wins ignores slower earlier response", async () => {
  const first = deferred();
  const second = deferred();
  const fetcher = (query) => (query === "a" ? first.promise : second.promise);
  const controller = createLatestSearch(fetcher, { fault: activeFault });

  const reqA = controller.search("a");
  const reqB = controller.search("b");

  second.resolve(["newest"]);
  await reqB;
  assert.deepEqual(controller.getState(), { query: "b", items: ["newest"] });

  first.resolve(["stale"]);
  await reqA;
  assert.deepEqual(controller.getState(), { query: "b", items: ["newest"] });
});

test("duplicate-action-guard rejects concurrent second submit and recovers after completion", async () => {
  const gate = deferred();
  const calls = [];
  const controller = createSingleFlightSubmit(async (payload) => {
    calls.push(payload);
    if (calls.length === 1) {
      await gate.promise;
    }
    return `saved:${payload}`;
  }, { fault: activeFault });

  const firstCall = controller.submit("order-1");
  const secondCall = await controller.submit("order-1");

  assert.deepEqual(secondCall, { accepted: false, reason: "already_in_flight" });
  assert.deepEqual(calls, ["order-1"]);

  gate.resolve();
  assert.deepEqual(await firstCall, { accepted: true, value: "saved:order-1" });
  assert.equal(controller.isBusy(), false);

  const nextCall = await controller.submit("order-2");
  assert.deepEqual(nextCall, { accepted: true, value: "saved:order-2" });
  assert.deepEqual(calls, ["order-1", "order-2"]);
});

test("subscription-cleanup detaches handler so post-dispose events are never delivered", () => {
  const bus = new EventEmitter();
  const received = [];
  const bridge = createEventBridge(bus, (event) => received.push(event), { fault: activeFault });

  bus.emit("update", "before-dispose");
  assert.deepEqual(received, ["before-dispose"]);

  bridge.dispose();
  bus.emit("update", "after-dispose");

  assert.deepEqual(received, ["before-dispose"]);
  assert.equal(bus.listenerCount("update"), 0);
});
