import { webUrl } from "./pilot-settings.mjs";

// This object is only a proposed URL for the confirmation UI. No network
// request or real browser tab exists until the signed action is approved.
export function openCandidate(windowId, value) {
  if (!Number.isSafeInteger(windowId) || windowId < 0)
    throw new Error("Open an Edge window before requesting a background tab.");
  return { id: -1, title: "在后台新建标签页", windowId, url: webUrl(value).href };
}

export async function createBackgroundTab(target, registry, active, timeout = 20000) {
  const { windowId, url } = openCandidate(target.windowId, target.url);
  const window = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
  if (window.id !== windowId || !active())
    throw new Error("The Edge window changed or the request expired.");
  const created = await chrome.tabs.create({ windowId, url, active: false });
  const id = created.id;
  if (!Number.isSafeInteger(id) || !registry.isFree(id))
    throw new Error("The new Edge tab is unavailable.");
  await registry.reserve(id);
  try {
    const deadline = performance.now() + timeout;
    // A freshly created tab can still report about:blank or an empty URL.
    // Never search for the destination by URL or take over a pre-existing tab.
    do {
      const tab = await chrome.tabs.get(id);
      if (!active() || !tab || tab.id !== id || tab.windowId !== windowId || !registry.isReserved(id))
        throw new Error("The new Edge tab changed or the request expired.");
      if (!tab.pendingUrl && tab.url && tab.url !== "about:blank") {
        if (webUrl(tab.url).origin !== new URL(url).origin)
          throw new Error("The new page redirected to another site. Confirm the destination before takeover.");
        return tab;
      }
      await new Promise(resolve => setTimeout(resolve, 75));
    } while (performance.now() < deadline);
    throw new Error("Timed out waiting for the new Edge tab to navigate.");
  } finally {
    registry.unreserve(id);
  }
}
