/**
 * Synthetic single-flight submit controller preventing duplicate concurrent mutations.
 * Baseline blocks a second concurrent call while the first is in flight and always resets in finally.
 * Fault "double-submit" omits the in-flight guard and forwards duplicate calls.
 */
export function createSingleFlightSubmit(submitFn, { fault = "baseline" } = {}) {
  let inFlight = false;

  return {
    isBusy() {
      return inFlight;
    },
    async submit(payload) {
      if (fault !== "double-submit" && inFlight) {
        return { accepted: false, reason: "already_in_flight" };
      }
      inFlight = true;
      try {
        const value = await submitFn(payload);
        return { accepted: true, value };
      } finally {
        inFlight = false;
      }
    },
  };
}
