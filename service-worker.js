const DEBUGGER_PROTOCOL_VERSION = "1.3";
const STORAGE_KEY = "siteSizeTabStats";

const tabStats = new Map();
const attachedTabs = new Set();
const requestDataByTab = new Map();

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
  for (const [tabId, state] of tabStats) serialized[String(tabId)] = state;

  try {
    await chrome.storage.session.set({ [STORAGE_KEY]: serialized });
  } catch (error) {
    console.warn("Site Size: session counter save failed.", error);
  }
}

async function restoreSessionStats() {
  try {
    const stored = await chrome.storage.session.get(STORAGE_KEY);
    for (const [tabId, state] of Object.entries(stored[STORAGE_KEY] || {})) {
      tabStats.set(Number(tabId), createTabState(
        state.url || "",
        Number(state.bytes) || 0,
        Number(state.startedAt) || Date.now()
      ));
    }
  } catch (error) {
    console.warn("Site Size: session counter restore failed.", error);
  }
}

async function updateTabBadge(tabId) {
  const state = tabStats.get(tabId);
  if (!state) return;

  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: "#287A45" });
    await chrome.action.setBadgeTextColor({ tabId, color: "#FFFFFF" });
    await chrome.action.setBadgeText({ tabId, text: formatBadge(state.bytes) });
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
  requestDataByTab.set(tabId, new Map());
  void saveSessionStats();
  void updateTabBadge(tabId);
}

async function attachDebugger(tabId) {
  if (attachedTabs.has(tabId)) return;

  try {
    await chrome.debugger.attach({ tabId }, DEBUGGER_PROTOCOL_VERSION);
    attachedTabs.add(tabId);
    requestDataByTab.set(tabId, new Map());

    await chrome.debugger.sendCommand({ tabId }, "Network.enable", {
      maxTotalBufferSize: 10000000,
      maxResourceBufferSize: 1000000
    });
    console.info(`Site Size: Network domain enabled for tab ${tabId}.`);
  } catch (error) {
    console.warn(`Site Size: debugger setup failed for tab ${tabId}:`, error);
  }
}

async function detachDebugger(tabId) {
  if (attachedTabs.has(tabId)) {
    try {
      await chrome.debugger.detach({ tabId });
    } catch {}
  }
  attachedTabs.delete(tabId);
  requestDataByTab.delete(tabId);
}

async function initializeExistingTabs() {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id == null) continue;

    if (!tabStats.has(tab.id)) tabStats.set(tab.id, createTabState(tab.url || ""));
    else if (tab.url) tabStats.get(tab.id).url = tab.url;

    if (tab.active) activeTabId = tab.id;

    if (tab.url && /^https?:\/\//i.test(tab.url)) {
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

chrome.tabs.onCreated.addListener(tab => {
  if (tab.id != null) resetTabCounter(tab.id, tab.pendingUrl || tab.url || "");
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
  if (tabStats.has(tabId)) await updateTabBadge(tabId);
  else await clearTabBadge(tabId);
  await attachDebugger(tabId);
});

chrome.tabs.onRemoved.addListener(async tabId => {
  await initialization;
  tabStats.delete(tabId);
  await detachDebugger(tabId);
  await saveSessionStats();
  if (activeTabId === tabId) activeTabId = null;
});

function getRequestMap(tabId) {
  if (!requestDataByTab.has(tabId)) requestDataByTab.set(tabId, new Map());
  return requestDataByTab.get(tabId);
}

function addTransferredBytes(tabId, bytes) {
  const state = tabStats.get(tabId);
  if (!state || !Number.isFinite(bytes) || bytes <= 0) return;
  state.bytes += bytes;
  void saveSessionStats();
  void updateTabBadge(tabId);
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (tabId == null || !tabStats.has(tabId)) return;

  const requests = getRequestMap(tabId);
  const requestId = params.requestId;

  if (method === "Network.requestWillBeSent") {
    // A redirect response is delivered as part of the next requestWillBeSent.
    if (params.redirectResponse) {
      const previous = requests.get(requestId);
      const redirectBytes = Number(params.redirectResponse.encodedDataLength) || 0;
      if (!previous?.fromCache) addTransferredBytes(tabId, redirectBytes);
    }
    if (!requests.has(requestId)) requests.set(requestId, { encodedBytes: 0, fromCache: false });
    return;
  }

  if (method === "Network.requestServedFromCache") {
    const entry = requests.get(requestId) || { encodedBytes: 0, fromCache: false };
    entry.fromCache = true;
    requests.set(requestId, entry);
    return;
  }

  if (method === "Network.responseReceived") {
    const response = params.response || {};
    const entry = requests.get(requestId) || { encodedBytes: 0, fromCache: false };
    if (response.fromDiskCache || response.fromPrefetchCache) entry.fromCache = true;
    requests.set(requestId, entry);
    return;
  }

  if (method === "Network.dataReceived") {
    const entry = requests.get(requestId) || { encodedBytes: 0, fromCache: false };
    entry.encodedBytes += Number(params.encodedDataLength) || 0;
    requests.set(requestId, entry);
    return;
  }

  if (method === "Network.loadingFinished") {
    const entry = requests.get(requestId) || { encodedBytes: 0, fromCache: false };
    requests.delete(requestId);

    if (!entry.fromCache) {
      const finalBytes = Number(params.encodedDataLength) || 0;
      // Prefer the CDP final total; use accumulated dataReceived events as fallback.
      addTransferredBytes(tabId, finalBytes > 0 ? finalBytes : entry.encodedBytes);
    }
    return;
  }

  if (method === "Network.loadingFailed") {
    const entry = requests.get(requestId);
    requests.delete(requestId);
    // Preserve bytes already transferred before an interrupted request.
    if (entry && !entry.fromCache) addTransferredBytes(tabId, entry.encodedBytes);
  }
});

chrome.debugger.onDetach.addListener((source, reason) => {
  const tabId = source.tabId;
  if (tabId == null) return;
  attachedTabs.delete(tabId);
  requestDataByTab.delete(tabId);
  console.info(`Site Size: debugger detached from tab ${tabId} (${reason}).`);
});

chrome.runtime.onInstalled.addListener(() => {
  initialization = restoreSessionStats().then(initializeExistingTabs);
});
chrome.runtime.onStartup.addListener(() => {
  initialization = restoreSessionStats().then(initializeExistingTabs);
});
initialization = restoreSessionStats().then(initializeExistingTabs);
