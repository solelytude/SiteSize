const DEBUGGER_PROTOCOL_VERSION = "1.3";
const STORAGE_KEY = "siteSizeTabStats";

const tabStats = new Map();
const attachedTabs = new Set();
const cachedRequestIdsByTab = new Map();

let activeTabId = null;
let initialization = Promise.resolve();

function createTabState(url = "", bytes = 0, startedAt = Date.now()) {
  return { url, bytes, startedAt };
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(2)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function formatBadge(bytes) {
  if (bytes < 1024) return `${Math.floor(bytes)}B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)}K`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)}M`;
  return `${(bytes / 1024 ** 3).toFixed(1)}G`;
}

async function saveSessionStats() {
  const serialized = {};
  for (const [tabId, state] of tabStats) {
    serialized[String(tabId)] = state;
  }

  try {
    await chrome.storage.session.set({ [STORAGE_KEY]: serialized });
  } catch (error) {
    console.warn("Site Size: session counter save failed.", error);
  }
}

async function restoreSessionStats() {
  try {
    const stored = await chrome.storage.session.get(STORAGE_KEY);
    const saved = stored[STORAGE_KEY] || {};

    for (const [tabId, state] of Object.entries(saved)) {
      tabStats.set(
        Number(tabId),
        createTabState(
          state.url || "",
          Number(state.bytes) || 0,
          Number(state.startedAt) || Date.now()
        )
      );
    }
  } catch (error) {
    console.warn("Site Size: session counter restore failed.", error);
  }
}

async function updateTabBadge(tabId) {
  const state = tabStats.get(tabId);
  if (!state) return;

  const text = formatBadge(state.bytes);

  try {
    await chrome.action.setBadgeBackgroundColor({
      tabId,
      color: "#287A45"
    });
    await chrome.action.setBadgeTextColor({
      tabId,
      color: "#FFFFFF"
    });
    await chrome.action.setBadgeText({ tabId, text });
    await chrome.action.setTitle({
      tabId,
      title: `Site Size\nDownloaded: ${formatBytes(state.bytes)}\n${state.url}`
    });
  } catch (error) {
    console.warn("Site Size: badge update failed.", error);
  }
}

async function clearTabBadge(tabId) {
  try {
    await chrome.action.setBadgeText({ tabId, text: "" });
    await chrome.action.setTitle({ tabId, title: "Site Size" });
  } catch {}
}

function resetTabCounter(tabId, url = "") {
  tabStats.set(tabId, createTabState(url));
  cachedRequestIdsByTab.set(tabId, new Set());
  void saveSessionStats();
  void updateTabBadge(tabId);
}

async function attachDebugger(tabId) {
  if (attachedTabs.has(tabId)) return;

  try {
    await chrome.debugger.attach({ tabId }, DEBUGGER_PROTOCOL_VERSION);
    attachedTabs.add(tabId);
    cachedRequestIdsByTab.set(tabId, new Set());

    await chrome.debugger.sendCommand({ tabId }, "Network.enable");
    console.info(`Site Size: Network monitoring enabled for tab ${tabId}.`);
  } catch (error) {
    console.warn(
      `Site Size: could not initialize monitoring for tab ${tabId}: ${error.message}`
    );
  }
}

async function detachDebugger(tabId) {
  if (attachedTabs.has(tabId)) {
    try {
      await chrome.debugger.detach({ tabId });
    } catch {}
  }

  attachedTabs.delete(tabId);
  cachedRequestIdsByTab.delete(tabId);
}

async function initializeExistingTabs() {
  const tabs = await chrome.tabs.query({});

  for (const tab of tabs) {
    if (tab.id == null) continue;

    if (!tabStats.has(tab.id)) {
      tabStats.set(tab.id, createTabState(tab.url || ""));
    } else if (tab.url) {
      tabStats.get(tab.id).url = tab.url;
    }

    if (tab.active) activeTabId = tab.id;

    if (tab.url && /^https?:\/\//i.test(tab.url)) {
      // Show a visible zero counter before attempting debugger attachment.
      await updateTabBadge(tab.id);
      await attachDebugger(tab.id);
    } else {
      await clearTabBadge(tab.id);
    }
  }

  await saveSessionStats();
}

chrome.action.setBadgeBackgroundColor({ color: "#287A45" });
chrome.action.setBadgeTextColor({ color: "#FFFFFF" });
chrome.action.setBadgeText({ text: "0B" });

chrome.tabs.onCreated.addListener((tab) => {
  if (tab.id == null) return;
  resetTabCounter(tab.id, tab.pendingUrl || tab.url || "");
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  await initialization;

  if (changeInfo.status === "loading") {
    resetTabCounter(tabId, changeInfo.url || tab.url || "");
    await attachDebugger(tabId);
    return;
  }

  if (changeInfo.url) {
    const state = tabStats.get(tabId) || createTabState();
    state.url = changeInfo.url;
    tabStats.set(tabId, state);
    void saveSessionStats();
  }

  if (changeInfo.status === "complete") {
    const state = tabStats.get(tabId) || createTabState(tab.url || "");
    state.url = tab.url || state.url;
    tabStats.set(tabId, state);

    await updateTabBadge(tabId);
    await attachDebugger(tabId);
    void saveSessionStats();
  }
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  await initialization;
  activeTabId = tabId;

  if (tabStats.has(tabId)) {
    await updateTabBadge(tabId);
  } else {
    await clearTabBadge(tabId);
  }

  await attachDebugger(tabId);
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await initialization;

  tabStats.delete(tabId);
  await detachDebugger(tabId);
  await saveSessionStats();

  if (activeTabId === tabId) activeTabId = null;
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (tabId == null) return;

  const state = tabStats.get(tabId);
  if (!state) return;

  if (method === "Network.requestServedFromCache") {
    const cachedIds = cachedRequestIdsByTab.get(tabId) || new Set();
    cachedIds.add(params.requestId);
    cachedRequestIdsByTab.set(tabId, cachedIds);
    return;
  }

  if (method === "Network.responseReceived") {
    const response = params.response || {};
    if (response.fromDiskCache || response.fromPrefetchCache) {
      const cachedIds = cachedRequestIdsByTab.get(tabId) || new Set();
      cachedIds.add(params.requestId);
      cachedRequestIdsByTab.set(tabId, cachedIds);
    }
    return;
  }

  if (method === "Network.loadingFinished") {
    const cachedIds = cachedRequestIdsByTab.get(tabId) || new Set();
    const wasCached = cachedIds.has(params.requestId);
    cachedIds.delete(params.requestId);
    cachedRequestIdsByTab.set(tabId, cachedIds);

    // Count completed responses even if requestWillBeSent was missed during attach.
    // Explicit browser-cache hits are excluded.
    if (!wasCached) {
      const receivedBytes = Number(params.encodedDataLength) || 0;
      state.bytes += receivedBytes;
      void saveSessionStats();
      void updateTabBadge(tabId);
    }
    return;
  }

  if (method === "Network.loadingFailed") {
    const cachedIds = cachedRequestIdsByTab.get(tabId);
    if (cachedIds) cachedIds.delete(params.requestId);
  }
});

chrome.debugger.onDetach.addListener((source, reason) => {
  const tabId = source.tabId;
  if (tabId == null) return;

  attachedTabs.delete(tabId);
  cachedRequestIdsByTab.delete(tabId);

  console.info(
    `Site Size: debugger detached from tab ${tabId} (${reason}).`
  );
});

chrome.runtime.onInstalled.addListener(() => {
  initialization = restoreSessionStats().then(initializeExistingTabs);
});

chrome.runtime.onStartup.addListener(() => {
  initialization = restoreSessionStats().then(initializeExistingTabs);
});

initialization = restoreSessionStats().then(initializeExistingTabs);
