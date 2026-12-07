const onButton = document.getElementById("on");
const offButton = document.getElementById("off");
const statusLabel = document.getElementById("status");

function render(enabled) {
  onButton.classList.toggle("active", enabled);
  offButton.classList.toggle("active", !enabled);
  statusLabel.textContent = enabled ? "Connected" : "Disconnected";
}

chrome.runtime.sendMessage({ type: "SITE_SIZE_GET_STATE" }, response => {
  if (chrome.runtime.lastError) {
    statusLabel.textContent = "Unavailable";
    return;
  }
  render(Boolean(response && response.enabled));
});

async function setEnabled(enabled) {
  onButton.disabled = true;
  offButton.disabled = true;
  statusLabel.textContent = "Updating…";
  try {
    const response = await chrome.runtime.sendMessage({ type: "SITE_SIZE_SET_ENABLED", enabled });
    if (!response || response.error) throw new Error(response && response.error ? response.error : "No response");
    render(response.enabled);
  } catch (error) {
    statusLabel.textContent = "Could not update";
  } finally {
    onButton.disabled = false;
    offButton.disabled = false;
  }
}

onButton.addEventListener("click", () => setEnabled(true));
offButton.addEventListener("click", () => setEnabled(false));
