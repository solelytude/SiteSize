const BUILD = "09";
const DEBUGGER_PROTOCOL_VERSION = "1.3";
const STORAGE_KEY = "siteSizeTabStats";
const ENABLED_KEY = "siteSizeEnabled";

const tabStats = new Map();
const attachedTabs = new Set();
const attachingTabs = new Set();
const reconnectTimers = new Map();
const reconnectAttempts = new Map();
const requestDataByTab = new Map();

let activeTabId = null;
let extensionEnabled = true;
let initialization = Promise.resolve();

console.info(`Site Size Build ${BUILD}: service worker started.`);

function isTrackableUrl(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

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
  if (bytes < 1024) return `${(Math.ceil((bytes / 1024) * 10) / 10).toFixed(1)}K`;
  if (bytes < 1023 * 1024) return `${Math.floor(bytes / 1024)}K`;

  const megabytes = Number((bytes / 1024 ** 2).toFixed(1));
  return `${megabytes}M`;
}

async function saveSessionStats() {
  const serialized = {};
  for (const [tabId, state] of tabStats) serialized[String(tabId)] = state;

  try {
    await chrome.storage.session.set({ [STORAGE_KEY]: serialized });
  } catch (error) {
    console.error(`Site Size Build ${BUILD}: failed to save session counters.`, error);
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
    console.info(`Site Size Build ${BUILD}: restored ${tabStats.size} tab counter(s).`);
  } catch (error) {
    console.error(`Site Size Build ${BUILD}: failed to restore session counters.`, error);
  }
}

async function setBadge(tabId, text, title) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: "#287A45" });
    await chrome.action.setBadgeTextColor({ tabId, color: "#FFFFFF" });
    await chrome.action.setBadgeText({ tabId, text });
    if (title) await chrome.action.setTitle({ tabId, title });
  } catch (error) {
    console.warn(`Site Size Build ${BUILD}: badge update failed for tab ${tabId}.`, error);
  }
}

async function updateTabBadge(tabId) {
  try {
    const state = tabStats.get(tabId);
    if (!state) return;

    await setBadge(
      tabId,
      formatBadge(state.bytes),
      `${attachedTabs.has(tabId) ? "Connected" : "Disconnected"}\nDownloaded: ${formatBytes(state.bytes)}\n${state.url}`
    );
  } catch (error) {
    console.warn(`Site Size Build ${BUILD}: updateTabBadge failed for tab ${tabId}.`, error);
  }
}
async function clearTabBadge(tabId) {
  try {
    await chrome.action.setBadgeText({ tabId, text: "" });
    await chrome.action.setTitle({ tabId, title: "Disconnected" });
  } catch {}
}

function resetTabCounter(tabId, url = "") {
  tabStats.set(tabId, createTabState(url));
  requestDataByTab.set(tabId, new Map());
  void saveSessionStats();
  void updateTabBadge(tabId).catch(error => {
    console.warn(`Site Size Build ${BUILD}: badge refresh rejected for tab ${tabId}.`, error);
  });
}

function showDebuggerError(tabId, stage, message) {
  console.error(`Site Size Build ${BUILD}: ${stage} failed for tab ${tabId}: ${message}`);
  void setBadge(tabId, "ERR", `Site Size | Build ${BUILD}\n${stage} failed: ${message}`);
}


function scheduleDebuggerReconnect(tabId) {
  if (!extensionEnabled || reconnectTimers.has(tabId)) return;

  const attempts = (reconnectAttempts.get(tabId) || 0) + 1;
  reconnectAttempts.set(tabId, attempts);

  if (attempts > 2) {
    reconnectAttempts.delete(tabId);
    console.warn(`Site Size Build ${BUILD}: reconnect limit reached for tab ${tabId}; waiting for the next tab event.`);
    return;
  }

  const timer = setTimeout(async () => {
    reconnectTimers.delete(tabId);

    if (!extensionEnabled || attachedTabs.has(tabId) || attachingTabs.has(tabId)) return;

    try {
      const tab = await chrome.tabs.get(tabId);
      if (!isTrackableUrl(tab.url)) return;

      console.info(`Site Size Build ${BUILD}: retrying debugger connection for tab ${tabId} (attempt ${attempts}/2).`);
      attachDebugger(tabId, tab.url);
    } catch {
      console.debug(`Site Size Build ${BUILD}: tab ${tabId} is no longer available; reconnect skipped.`);
    }
  }, 300);

  reconnectTimers.set(tabId, timer);
}

function attachDebugger(tabId, url = "") {
  if (!extensionEnabled) {
    void updateTabBadge(tabId);
    return;
  }

  if (url && !isTrackableUrl(url)) {
    console.debug(`Site Size Build ${BUILD}: skipping debugger for unsupported URL on tab ${tabId}: ${url}`);
    void clearTabBadge(tabId);
    return;
  }

  if (attachedTabs.has(tabId)) {
    console.debug(`Site Size Build ${BUILD}: debugger already connected to tab ${tabId}.`);
    return;
  }

  if (attachingTabs.has(tabId)) {
    console.debug(`Site Size Build ${BUILD}: attach already pending for tab ${tabId}.`);
    return;
  }

  attachingTabs.add(tabId);
  console.info(`Site Size Build ${BUILD}: calling debugger.attach for tab ${tabId}.`);

  chrome.debugger.attach({ tabId }, DEBUGGER_PROTOCOL_VERSION, () => {
    const attachError = chrome.runtime.lastError;
    attachingTabs.delete(tabId);

    if (attachError) {
      // Restricted browser pages are expected and are not monitoring failures.
      if (/Cannot access a chrome:\/\//i.test(attachError.message || "")) {
        console.debug(`Site Size Build ${BUILD}: debugger unavailable for browser-internal tab ${tabId}.`);
        void clearTabBadge(tabId);
        return;
      }
      showDebuggerError(tabId, "debugger.attach", attachError.message);
      return;
    }

    attachedTabs.add(tabId);
    if (!extensionEnabled) {
      detachDebugger(tabId);
      return;
    }
    requestDataByTab.set(tabId, new Map());
    console.info(`Site Size Build ${BUILD}: debugger.attach callback succeeded for tab ${tabId}.`);

    chrome.debugger.sendCommand(
      { tabId },
      "Network.enable",
      { maxTotalBufferSize: 10000000, maxResourceBufferSize: 1000000 },
      () => {
        const networkError = chrome.runtime.lastError;

        if (!extensionEnabled) {
          detachDebugger(tabId);
          return;
        }

        if (networkError) {
          const message = networkError.message || String(networkError);
          if (/Detached while handling command|Debugger is not attached|Target closed/i.test(message)) {
            attachedTabs.delete(tabId);
            attachingTabs.delete(tabId);
            requestDataByTab.delete(tabId);
            console.warn(`Site Size Build ${BUILD}: debugger disconnected during Network.enable on tab ${tabId}; scheduling a reconnect.`);
            scheduleDebuggerReconnect(tabId);
            return;
          }

          showDebuggerError(tabId, "Network.enable", message);
          return;
        }

        reconnectAttempts.delete(tabId);
        console.info(`Site Size Build ${BUILD}: Network.enable callback succeeded for tab ${tabId}.`);
        void updateTabBadge(tabId);
      }
    );
  });
}

function detachDebugger(tabId) {
  const reconnectTimer = reconnectTimers.get(tabId);
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimers.delete(tabId);
  reconnectAttempts.delete(tabId);

  if (!attachedTabs.has(tabId)) {
    attachingTabs.delete(tabId);
    requestDataByTab.delete(tabId);
    return;
  }

  chrome.debugger.detach({ tabId }, () => {
    const error = chrome.runtime.lastError;
    if (error) console.warn(`Site Size Build ${BUILD}: detach failed for tab ${tabId}: ${error.message}`);
    attachedTabs.delete(tabId);
    attachingTabs.delete(tabId);
    requestDataByTab.delete(tabId);
    void updateTabBadge(tabId);
  });
}

async function restoreExtensionState() {
  try {
    const stored = await chrome.storage.local.get(ENABLED_KEY);
    extensionEnabled = stored[ENABLED_KEY] !== false;
    console.info(`Site Size Build ${BUILD}: extension ${extensionEnabled ? "enabled" : "disabled"}.`);
  } catch (error) {
    console.warn(`Site Size Build ${BUILD}: could not restore enabled state; defaulting to enabled.`, error);
    extensionEnabled = true;
  }
}

async function initializeExistingTabs() {
  console.info(`Site Size Build ${BUILD}: initializing open tabs once.`);
  const tabs = await chrome.tabs.query({});

  for (const tab of tabs) {
    if (tab.id == null) continue;

    if (!tabStats.has(tab.id)) tabStats.set(tab.id, createTabState(tab.url || ""));
    else if (tab.url) tabStats.get(tab.id).url = tab.url;

    if (tab.active) activeTabId = tab.id;

    if (isTrackableUrl(tab.url)) {
      if (extensionEnabled) attachDebugger(tab.id, tab.url);
      await updateTabBadge(tab.id);
    } else {
      await clearTabBadge(tab.id);
    }
  }

  await saveSessionStats();
  console.info(`Site Size Build ${BUILD}: initialization complete.`);
}

chrome.action.setBadgeBackgroundColor({ color: "#287A45" });
chrome.action.setBadgeTextColor({ color: "#FFFFFF" });
chrome.action.setBadgeText({ text: "0B" });

chrome.tabs.onCreated.addListener(tab => {
  if (tab.id == null) return;
  console.info(`Site Size Build ${BUILD}: tab created ${tab.id}.`);
  resetTabCounter(tab.id, tab.pendingUrl || tab.url || "");
});

// This fires before the main-frame navigation starts loading its resources.
// Reset here, rather than in tabs.onUpdated(status=loading), to avoid clearing
// request bookkeeping after some of the new page's network events have arrived.
chrome.webNavigation.onBeforeNavigate.addListener(details => {
  if (details.frameId !== 0 || details.tabId < 0) return;

  void initialization.then(() => {
    resetTabCounter(details.tabId, details.url || "");
    if (extensionEnabled && isTrackableUrl(details.url)) attachDebugger(details.tabId, details.url);
    else void clearTabBadge(details.tabId);
  });
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  await initialization;

  const currentUrl = changeInfo.url || tab.url || "";
  if (changeInfo.url) {
    const state = tabStats.get(tabId) || createTabState();
    state.url = changeInfo.url;
    tabStats.set(tabId, state);
    void saveSessionStats();
  }

  // Fallback attachment for tabs where the webNavigation event was missed.
  if (changeInfo.status === "loading" || changeInfo.status === "complete") {
    if (extensionEnabled && isTrackableUrl(currentUrl)) attachDebugger(tabId, currentUrl);
    else if (currentUrl && !isTrackableUrl(currentUrl)) void clearTabBadge(tabId);
  }

  if (changeInfo.status === "complete") {
    const state = tabStats.get(tabId) || createTabState(currentUrl);
    state.url = currentUrl || state.url;
    tabStats.set(tabId, state);
    await updateTabBadge(tabId);
    void saveSessionStats();
  }
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  await initialization;
  activeTabId = tabId;

  try {
    const tab = await chrome.tabs.get(tabId);
    if (isTrackableUrl(tab.url)) {
      if (tabStats.has(tabId)) await updateTabBadge(tabId);
      if (extensionEnabled) attachDebugger(tabId, tab.url);
    } else {
      await clearTabBadge(tabId);
    }
  } catch {
    await clearTabBadge(tabId);
  }
});

chrome.tabs.onRemoved.addListener(async tabId => {
  await initialization;
  tabStats.delete(tabId);
  const reconnectTimer = reconnectTimers.get(tabId);
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimers.delete(tabId);
  reconnectAttempts.delete(tabId);
  detachDebugger(tabId);
  await saveSessionStats();
  if (activeTabId === tabId) activeTabId = null;
});

function getRequestMap(tabId) {
  if (!requestDataByTab.has(tabId)) requestDataByTab.set(tabId, new Map());
  return requestDataByTab.get(tabId);
}

function addTransferredBytes(tabId, bytes, source) {
  const state = tabStats.get(tabId);
  if (!state || !Number.isFinite(bytes) || bytes <= 0) return;

  state.bytes += bytes;
  console.info(`Site Size Build ${BUILD}: tab ${tabId} +${bytes} bytes (${source}); total ${state.bytes}.`);
  void saveSessionStats();
  void updateTabBadge(tabId);
}

chrome.debugger.onEvent.addListener((source, method, params = {}) => {
  const tabId = source.tabId;
  if (!extensionEnabled || tabId == null || !tabStats.has(tabId)) return;

  if (method.startsWith("Network.")) {
    console.debug(`Site Size Build ${BUILD}: CDP ${method} on tab ${tabId}.`);
  }

  const requests = getRequestMap(tabId);
  const requestId = params.requestId;

  if (method === "Network.requestWillBeSent") {
    if (params.redirectResponse) {
      const previous = requests.get(requestId);
      const redirectBytes = Number(params.redirectResponse.encodedDataLength) || 0;
      const redirectFromCache = params.redirectResponse.fromDiskCache || params.redirectResponse.fromPrefetchCache;
      if (!previous?.fromCache && !redirectFromCache) {
        addTransferredBytes(tabId, redirectBytes, "redirect");
      }
    }

    // A redirect reuses the requestId. Start fresh accounting for its next hop.
    requests.set(requestId, { encodedBytes: 0, fromCache: false });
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
      addTransferredBytes(tabId, finalBytes > 0 ? finalBytes : entry.encodedBytes, "loadingFinished");
    }
    return;
  }

  if (method === "Network.loadingFailed") {
    const entry = requests.get(requestId);
    requests.delete(requestId);
    if (entry && !entry.fromCache) addTransferredBytes(tabId, entry.encodedBytes, "loadingFailed");
  }
});

chrome.debugger.onDetach.addListener((source, reason) => {
  const tabId = source.tabId;
  if (tabId == null) return;

  attachedTabs.delete(tabId);
  attachingTabs.delete(tabId);
  requestDataByTab.delete(tabId);

  console.warn(`Site Size Build ${BUILD}: debugger detached from tab ${tabId}; reason: ${reason}.`);
});

chrome.runtime.onInstalled.addListener(details => {
  console.info(`Site Size Build ${BUILD}: onInstalled (${details.reason}); initialization already scheduled once.`);
});

chrome.runtime.onStartup.addListener(() => {
  console.info(`Site Size Build ${BUILD}: browser startup; initialization already scheduled once.`);
});

// Exactly one initialization per service-worker instance.
async function setExtensionEnabled(enabled) {
  extensionEnabled = enabled;
  await chrome.storage.local.set({ [ENABLED_KEY]: enabled });
  const tabs = await chrome.tabs.query({});

  if (!enabled) {
    for (const tab of tabs) {
      if (tab.id == null) continue;
      detachDebugger(tab.id);
      await updateTabBadge(tab.id);
    }
    console.info(`Site Size Build ${BUILD}: extension switched OFF.`);
    return;
  }

  for (const tab of tabs) {
    if (tab.id == null || !isTrackableUrl(tab.url)) continue;
    if (!tabStats.has(tab.id)) tabStats.set(tab.id, createTabState(tab.url || ""));
    attachDebugger(tab.id, tab.url);
    await updateTabBadge(tab.id);
  }
  console.info(`Site Size Build ${BUILD}: extension switched ON.`);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "SITE_SIZE_SET_ENABLED") return;
  void initialization.then(async () => {
    try {
      await setExtensionEnabled(message.enabled === true);
      sendResponse({ enabled: extensionEnabled });
    } catch (error) {
      console.error(`Site Size Build ${BUILD}: failed to change enabled state.`, error);
      sendResponse({ enabled: extensionEnabled, error: String(error) });
    }
  });
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "SITE_SIZE_GET_STATE") return;
  void initialization.then(() => sendResponse({ enabled: extensionEnabled }));
  return true;
});

initialization = restoreSessionStats().then(restoreExtensionState).then(initializeExistingTabs);
