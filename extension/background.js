// ─────────────────────────────────────────────────────────────────────────────
// ShhhGift — Background Service Worker
// This is the tiny brain that wakes up every time you click the extension icon.
// Its only job: make sure you're on WhatsApp Web, then inject the sidebar.
// ─────────────────────────────────────────────────────────────────────────────

chrome.action.onClicked.addListener(async (tab) => {

  // First things first — are we even on WhatsApp Web?
  // If not, nudge the user to go there before clicking again.
  if (!tab.url || !tab.url.includes("web.whatsapp.com")) {
    chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => alert(
        "ShhhGift works on WhatsApp Web only!\n\n" +
        "Please open web.whatsapp.com, open a chat, then click the icon again. 🎁"
      )
    });
    return;
  }

  // Re-inject the CSS on every click — this avoids a common Chrome gotcha where
  // the tab was open before the extension loaded and the styles aren't there yet.
  try {
    await chrome.scripting.insertCSS({
      target: { tabId: tab.id },
      files: ["sidebar.css"]
    });
  } catch (_) {
    // CSS might already be injected — that's fine, we just swallow the error.
  }

  // Same thing for the content script itself.
  // The script has an internal guard (window.__shhhGiftLoaded) so even if
  // it runs twice it won't double-initialise.
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"]
    });
  } catch (_) {
    // Script might already be running — swallow safely.
  }

  // Give the script 100ms to boot up, then send the "start scanning" signal.
  // Without this tiny delay the message can arrive before the listener is ready.
  setTimeout(() => {
    chrome.tabs.sendMessage(tab.id, { action: "extract" });
  }, 100);

});