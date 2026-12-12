import assert from "node:assert/strict";
import test from "node:test";

async function retryOperation(fn, maxAttempts) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

test("case 002 companion check: real retry loop recovers on attempt 3 and throws when exhausted", async () => {
  let seenAttempts = 0;
  const result = await retryOperation(async () => {
    seenAttempts += 1;
    if (seenAttempts < 3) throw new Error("transient");
    return "recovered";
  }, 3);
  assert.equal(result, "recovered");
  assert.equal(seenAttempts, 3);

  let failedAttempts = 0;
  await assert.rejects(
    retryOperation(async () => {
      failedAttempts += 1;
      throw new Error("permanent");
    }, 2),
    /permanent/,
  );
  assert.equal(failedAttempts, 2);
});
