/**
 * Synthetic event subscription wrapper demonstrating deterministic cleanup on dispose.
 * Baseline removes its listener on dispose().
 * Fault "leaked-listener" leaves the handler subscribed after dispose().
 */
export function createEventBridge(bus, onMessage, { fault = "baseline" } = {}) {
  let disposed = false;
  const handler = (event) => {
    onMessage(event);
  };
  bus.on("update", handler);

  return {
    isDisposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (fault !== "leaked-listener") {
        bus.off("update", handler);
      }
    },
  };
}
