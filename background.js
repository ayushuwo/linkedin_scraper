// Make the toolbar icon open the side panel (instead of a popup) on click.
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

const JOB_URL_RE = /linkedin\.com\/jobs\/(view|collections|search)/i;

function notifyIfJobTab(tabId, url) {
  if (!url || !JOB_URL_RE.test(url)) return;
  // The side panel may not be open; ignore "no receiver" errors.
  chrome.runtime.sendMessage({ type: "TAB_CHANGED", tabId, url }).catch(() => {});
}

// Switching to a different tab that's already on a job posting.
chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId).then((tab) => notifyIfJobTab(tabId, tab.url)).catch(() => {});
});

// Navigating within a tab (LinkedIn is a single-page app, so the URL changes
// without a full reload when you click a different job in a list).
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" || changeInfo.url) {
    notifyIfJobTab(tabId, tab.url);
  }
});
