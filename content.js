(() => {
  if (globalThis.__siteSizeResourceTimingStarted) return;
  globalThis.__siteSizeResourceTimingStarted = true;

  const BUILD = "11";
  const BATCH_DELAY_MS = 250;
  const MAX_BATCH_SIZE = 100;
  let pendingEntries = [];
  let flushTimer = null;

  function queueEntry(entry) {
    if (!entry || entry.entryType !== "resource") return;
    const transferSize = Number(entry.transferSize) || 0;
    if (transferSize <= 0) return;

    pendingEntries.push({
      transferSize,
      encodedBodySize: Number(entry.encodedBodySize) || 0,
      initiatorType: String(entry.initiatorType || "")
    });

    if (pendingEntries.length >= MAX_BATCH_SIZE) flush();
    else if (!flushTimer) flushTimer = setTimeout(flush, BATCH_DELAY_MS);
  }

  function flush() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (!pendingEntries.length) return;

    const entries = pendingEntries;
    pendingEntries = [];
    try {
      chrome.runtime.sendMessage({
        type: "SITE_SIZE_RESOURCE_TIMING",
        entries
      }, () => {
        if (chrome.runtime.lastError) {
          console.debug(`Site Size Build ${BUILD}: Resource Timing batch was not delivered.`);
        }
      });
    } catch (error) {
      console.debug(`Site Size Build ${BUILD}: could not send Resource Timing batch.`, error);
    }
  }

  if ("PerformanceObserver" in window) {
    try {
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) queueEntry(entry);
      });
      observer.observe({ type: "resource", buffered: true });
    } catch (error) {
      console.warn(`Site Size Build ${BUILD}: buffered Resource Timing observer unavailable.`, error);
      for (const entry of performance.getEntriesByType("resource")) queueEntry(entry);
    }
  } else {
    for (const entry of performance.getEntriesByType("resource")) queueEntry(entry);
  }

  addEventListener("pagehide", flush, { once: true });
})();
