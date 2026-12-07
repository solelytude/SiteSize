const BUILD = "11";
const STORAGE_KEY = "siteSizeTabStats";
const ENABLED_KEY = "siteSizeEnabled";

const tabStats = new Map();
let activeTabId = null;
let extensionEnabled = true;
let initialization = Promise.resolve();

console.info(`Site Size Build ${BUILD}: Resource Timing service worker started.`);

function isTrackableUrl(url) {
  return typeof url === "string" && /^https?:\\/\\//i.test(url);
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
  await setBadge(
    tabId,
    formatBadge(state.bytes),
    `Resource Timing | ${extensionEnabled ? "Enabled" : "Disabled"}\nMeasured: ${formatBytes(state.bytes)}\n${state.url}`
  );
}

async function clearTabBadge(tabId) {
  try {
    await chrome.action.setBadgeText({ tabId, text: "" });
    await chrome.action.setTitle({ tabId, title: "Site Size" });
  } catch {}
}

function resetTabCounter(tabId, url = "") {
  tabStats.set(tabId, createTabState(url));
  void saveSessionStats();
  void updateTabBadge(tabId);
}

async function injectIntoExistingTab(tab) {
  if (tab.id == null || !isTrackableUrl(tab.url)) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: ["content.js"]
    });
  } catch (error) {
    console.debug(`Site Size Build ${BUILD}: could not inject into tab ${tab.id}: ${error.message}`);
  }
}

async function initializeExistingTabs() {
  console.info(`Site Size Build ${BUILD}: initializing existing tabs.`);
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id == null) continue;
    if (!tabStats.has(tab.id)) tabStats.set(tab.id, createTabState(tab.url || ""));
    else if (tab.url) tabStats.get(tab.id).url = tab.url;
    if (tab.active) activeTabId = tab.id;

    if (isTrackableUrl(tab.url)) {
      if (extensionEnabled) await injectIntoExistingTab(tab);
      await updateTabBadge(tab.id);
    } else {
      await clearTabBadge(tab.id);
    }
  }
  await saveSessionStats();
  console.info(`Site Size Build ${BUILD}: initialization complete.`);
}

async function restoreExtensionState() {
  try {
    const stored = await chrome.storage.local.get(ENABLED_KEY);
    extensionEnabled = stored[ENABLED_KEY] !== false;
  } catch (error) {
    console.warn(`Site Size Build ${BUILD}: could not restore enabled state.`, error);
    extensionEnabled = true;
  }
}

function addTransferredBytes(tabId, bytes, entriesCount) {
  const state = tabStats.get(tabId);
  if (!state || !extensionEnabled || !Number.isFinite(bytes) || bytes <= 0) return;
  state.bytes += bytes;
  console.debug(`Site Size Build ${BUILD}: tab ${tabId} +${bytes} bytes from ${entriesCount} Resource Timing entr(y/ies); total ${state.bytes}.`);
  void saveSessionStats();
  void updateTabBadge(tabId);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "SITE_SIZE_RESOURCE_TIMING") return;
  void initialization.then(() => {
    const tabId = sender.tab && sender.tab.id;
    if (tabId == null || !extensionEnabled || !tabStats.has(tabId)) {
      sendResponse({ accepted: false });
      return;
    }
    const entries = Array.isArray(message.entries) ? message.entries : [];
    let totalBytes = 0;
    let validEntries = 0;
    for (const entry of entries) {
      const size = Number(entry && entry.transferSize);
      if (Number.isFinite(size) && size > 0) {
        totalBytes += size;
        validEntries++;
      }
    }
    if (totalBytes > 0) addTransferredBytes(tabId, totalBytes, validEntries);
    sendResponse({ accepted: true, countedEntries: validEntries, countedBytes: totalBytes });
  });
  return true;
});

chrome.action.setBadgeBackgroundColor({ color: "#287A45" });
chrome.action.setBadgeTextColor({ color: "#FFFFFF" });
chrome.action.setBadgeText({ text: "0B" });

chrome.tabs.onCreated.addListener(tab => {
  if (tab.id != null) resetTabCounter(tab.id, tab.pendingUrl || tab.url || "");
});

chrome.webNavigation.onBeforeNavigate.addListener(details => {
  if (details.frameId !== 0 || details.tabId < 0) return;
  void initialization.then(async () => {
    resetTabCounter(details.tabId, details.url || "");
    if (!isTrackableUrl(details.url)) await clearTabBadge(details.tabId);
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
  if (changeInfo.status === "complete" && isTrackableUrl(currentUrl)) {
    const state = tabStats.get(tabId) || createTabState(currentUrl);
    state.url = currentUrl || state.url;
    tabStats.set(tabId, state);
    await updateTabBadge(tabId);
    void saveSessionStats();
  } else if (currentUrl && !isTrackableUrl(currentUrl)) {
    await clearTabBadge(tabId);
  }
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  await initialization;
  activeTabId = tabId;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (isTrackableUrl(tab.url)) {
      if (tabStats.has(tabId)) await updateTabBadge(tabId);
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

async function setExtensionEnabled(enabled) {
  extensionEnabled = enabled;
  await chrome.storage.local.set({ [ENABLED_KEY]: enabled });
  const tabs = await chrome.tabs.query({});
  if (enabled) {
    for (const tab of tabs) {
      if (tab.id == null || !isTrackableUrl(tab.url)) continue;
      if (!tabStats.has(tab.id)) tabStats.set(tab.id, createTabState(tab.url || ""));
      await injectIntoExistingTab(tab);
      await updateTabBadge(tab.id);
    }
  } else {
    for (const tab of tabs) {
      if (tab.id != null) await updateTabBadge(tab.id);
    }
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
