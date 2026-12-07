const BUILD = "10";
const STORAGE_KEY = "siteSizeTabStats";
const ENABLED_KEY = "siteSizeEnabled";

const tabStats = new Map();

let activeTabId = null;
let extensionEnabled = true;
let initialization = Promise.resolve();

console.info(`Site Size Build ${BUILD}: service worker started (webRequest mode; no debugger).`);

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
  return `${Number((bytes / 1024 ** 2).toFixed(1))}M`;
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
  const state = tabStats.get(tabId);
  if (!state) return;

  const connected = extensionEnabled && isTrackableUrl(state.url);
  await setBadge(
    tabId,
    formatBadge(state.bytes),
    `${connected ? "Connected" : "Disconnected"}\nDownloaded: ${formatBytes(state.bytes)}\n${state.url}`
  );
}

async function clearTabBadge(tabId) {
  try {
    await chrome.action.setBadgeText({ tabId, text: "" });
    await chrome.action.setTitle({ tabId, title: "Disconnected" });
  } catch {}
}

function resetTabCounter(tabId, url = "") {
  tabStats.set(tabId, createTabState(url));
  void saveSessionStats();
  void updateTabBadge(tabId);
}

function addTransferredBytes(tabId, bytes, source) {
  if (!extensionEnabled || tabId < 0) return;
  const state = tabStats.get(tabId);
  if (!state || !Number.isSafeInteger(bytes) || bytes <= 0) return;

  state.bytes += bytes;
  console.info(`Site Size Build ${BUILD}: tab ${tabId} +${bytes} bytes (${source}); total ${state.bytes}.`);
  void saveSessionStats();
  void updateTabBadge(tabId);
}

// Content-Length is the only body-size signal available to this implementation.
// It is absent for many chunked/dynamically-delimited responses.
function getContentLength(responseHeaders) {
  if (!Array.isArray(responseHeaders)) return null;

  const values = responseHeaders
    .filter(header => header && header.name && header.name.toLowerCase() === "content-length")
    .map(header => String(header.value || "").trim());

  if (values.length === 0) return null;
  const normalized = values[0];
  if (!/^\d+$/.test(normalized)) return null;

  const bytes = Number(normalized);
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
}

function countWebResponse(details, source) {
  if (!extensionEnabled || details.tabId < 0 || details.fromCache) return;
  const bytes = getContentLength(details.responseHeaders);
  if (bytes == null) {
    console.debug(`Site Size Build ${BUILD}: no usable Content-Length for ${details.url} (${source}).`);
    return;
  }
  addTransferredBytes(details.tabId, bytes, source);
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
  console.info(`Site Size Build ${BUILD}: initializing open tabs.`);
  const tabs = await chrome.tabs.query({});

  for (const tab of tabs) {
    if (tab.id == null) continue;
    if (!tabStats.has(tab.id)) tabStats.set(tab.id, createTabState(tab.url || ""));
    else if (tab.url) tabStats.get(tab.id).url = tab.url;

    if (tab.active) activeTabId = tab.id;

    if (isTrackableUrl(tab.url)) await updateTabBadge(tab.id);
    else await clearTabBadge(tab.id);
  }

  await saveSessionStats();
  console.info(`Site Size Build ${BUILD}: initialization complete.`);
}

chrome.action.setBadgeBackgroundColor({ color: "#287A45" });
chrome.action.setBadgeTextColor({ color: "#FFFFFF" });
chrome.action.setBadgeText({ text: "0B" });

chrome.tabs.onCreated.addListener(tab => {
  if (tab.id == null) return;
  resetTabCounter(tab.id, tab.pendingUrl || tab.url || "");
});

chrome.webNavigation.onBeforeNavigate.addListener(details => {
  if (details.frameId !== 0 || details.tabId < 0) return;

  void initialization.then(() => {
    resetTabCounter(details.tabId, details.url || "");
    if (isTrackableUrl(details.url)) void updateTabBadge(details.tabId);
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

  if (changeInfo.status === "complete") {
    const state = tabStats.get(tabId) || createTabState(currentUrl);
    state.url = currentUrl || state.url;
    tabStats.set(tabId, state);
    if (isTrackableUrl(state.url)) await updateTabBadge(tabId);
    else await clearTabBadge(tabId);
    void saveSessionStats();
  }
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  await initialization;
  activeTabId = tabId;

  try {
    const tab = await chrome.tabs.get(tabId);
    if (isTrackableUrl(tab.url)) {
      const state = tabStats.get(tabId) || createTabState(tab.url);
      state.url = tab.url || state.url;
      tabStats.set(tabId, state);
      await updateTabBadge(tabId);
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
  await saveSessionStats();
  if (activeTabId === tabId) activeTabId = null;
});

// Observe all HTTP(S) responses, including cross-origin subresources.
// No debugger API is used, so Chrome's debugging notification is not triggered.
chrome.webRequest.onCompleted.addListener(
  details => {
    void initialization.then(() => countWebResponse(details, "completed"));
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

// Count redirect response bodies separately; the final response is handled by onCompleted.
chrome.webRequest.onBeforeRedirect.addListener(
  details => {
    void initialization.then(() => countWebResponse(details, "redirect"));
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

chrome.runtime.onInstalled.addListener(details => {
  console.info(`Site Size Build ${BUILD}: onInstalled (${details.reason}).`);
});

chrome.runtime.onStartup.addListener(() => {
  console.info(`Site Size Build ${BUILD}: browser startup.`);
});

async function setExtensionEnabled(enabled) {
  extensionEnabled = enabled;
  await chrome.storage.local.set({ [ENABLED_KEY]: enabled });
  const tabs = await chrome.tabs.query({});

  for (const tab of tabs) {
    if (tab.id == null) continue;
    if (tab.url) {
      const state = tabStats.get(tab.id) || createTabState(tab.url);
      state.url = tab.url;
      tabStats.set(tab.id, state);
    }
    if (isTrackableUrl(tab.url)) await updateTabBadge(tab.id);
    else await clearTabBadge(tab.id);
  }

  console.info(`Site Size Build ${BUILD}: extension switched ${enabled ? "ON" : "OFF"}.`);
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
