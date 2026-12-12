/**
 * Synthetic async search controller demonstrating latest-result-wins ordering.
 * Baseline drops stale out-of-order responses using a monotonic request id.
 * Fault "stale-overwrite" omits that guard so slow older responses overwrite newer state.
 */
export function createLatestSearch(fetcher, { fault = "baseline" } = {}) {
  let latestId = 0;
  let current = null;

  return {
    getState() {
      return current;
    },
    async search(query) {
      const requestId = ++latestId;
      const result = await fetcher(query);
      if (fault === "stale-overwrite" || requestId === latestId) {
        current = { query, items: result };
      }
      return current;
    },
  };
}
