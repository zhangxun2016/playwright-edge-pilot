"use strict";
const { spawnSync } = require("node:child_process");
const { win32 } = require("node:path");

// Installed by the local Playwright MCP patch. The relay and BrowserBackend
// are in the same process for Pilot's stdio, non-shared extension connection.
const schema = {
  name: "browser_takeover_tab",
  description: "Take over existing Edge tab N (one-based, left to right) in the background. Call once, without listing tabs first. Selects the approved tab and groups it with this session. If grouping moves it, requestedTabNumber is the original position and tabNumber is the new position. Does not read page content. Only set force=true for an explicit request to forcibly take over this numbered tab. Never escalate a failed normal request.",
  inputSchema: {
    type: "object",
    properties: {
      tabNumber: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      force: { type: "boolean", default: false, description: "Transfer this single tab from another Pilot session only on explicit user request." }
    },
    required: ["tabNumber"],
    additionalProperties: false
  }
};

const openSchema = {
  name: "browser_open_tab",
  description: "Open one HTTP(S) URL in a new background tab in the current Edge window and select it for Pilot. Works with or without a prior connection. Use only when the user asks to open a new page, never to select an existing tab.",
  inputSchema: {
    type: "object", properties: { url: { type: "string", format: "uri" } },
    required: ["url"], additionalProperties: false
  }
};

function openUrl(args) {
  const value = args?.url;
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\x00-\x20\\]/.test(value) ||
      Object.keys(args).some(k => k !== "url" && k !== "_meta"))
    throw new Error("Supply only url, an absolute HTTP or HTTPS URL.");
  const url = new URL(value);
  if (url.username || url.password || url.hostname.includes("*"))
    throw new Error("Use a web URL without credentials or wildcards.");
  return url.href;
}

// On macOS a running Edge process may have no windows. Check window metadata
// only, without sending Apple Events, activating Edge or starting the app.
function requireWindow(run = spawnSync) {
  const check = `ObjC.import("CoreGraphics");
    ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0))).some(w =>
      w.kCGWindowOwnerName === "Microsoft Edge" && w.kCGWindowLayer === 0 &&
      w.kCGWindowBounds.Width > 0 && w.kCGWindowBounds.Height > 0) ? "yes" : "no"`;
  const result = run("/usr/bin/osascript", ["-l", "JavaScript", "-e", check],
    { encoding: "utf8", timeout: 3000 });
  if (result.status !== 0 || result.stdout.trim() !== "yes")
    throw new Error("No visible Microsoft Edge window found. Open an Edge window first.");
}

// Only connect to an existing window in this login session. In particular,
// Windows startup boost can leave msedge.exe running with no windows at all.
function runningEdge(opening, platform = process.platform, run = spawnSync, env = process.env) {
  if (platform === "darwin") {
    if (run("/usr/bin/pgrep", ["-x", "Microsoft Edge"], { timeout: 3000 }).status !== 0)
      throw new Error("Open Microsoft Edge yourself before using this pilot.");
    if (opening) requireWindow(run);
    return; // Playwright resolves the macOS app bundle.
  }
  if (platform !== "win32") throw new Error("Edge Pilot requires macOS or Windows.");
  const powershell = win32.join(env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const query = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '$session = (Get-Process -Id $PID).SessionId',
    '$paths = @(Get-Process -Name msedge -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session -and $_.MainWindowHandle -ne 0 } | Select-Object -ExpandProperty Path -Unique)',
    'if ($paths.Count -ne 1) { exit 3 }',
    '[Console]::Write($paths[0])'
  ].join("; ");
  const result = run(powershell, ["-NoProfile", "-NonInteractive", "-Command", query],
    { windowsHide: true, shell: false, encoding: "utf8", timeout: 7000 });
  const exe = result.stdout?.trim() || "";
  // The profile lookup is for stable Edge. Do not launch another channel or
  // an arbitrary process that happens to be called msedge.exe.
  const roots = [env["ProgramFiles(x86)"], env.ProgramFiles, env.ProgramW6432, env.LOCALAPPDATA];
  if (result.status !== 0 || !roots.some(root => root && win32.isAbsolute(root) &&
      win32.join(root, "Microsoft", "Edge", "Application", "msedge.exe").toLowerCase() === exe.toLowerCase()))
    throw new Error("请先打开 Microsoft Edge 正式版窗口，并确认 Windows PowerShell 可用。");
  return exe;
}

function tabNumber(args) {
  const n = args?.tabNumber;
  if (!Number.isSafeInteger(n) || n < 1 || Object.keys(args).some(k => k !== "tabNumber" && k !== "force" && k !== "_meta"))
    throw new Error("Supply only a positive one-based tabNumber and optional boolean force.");
  if (Object.hasOwn(args, "force") && typeof args.force !== "boolean")
    throw new Error("force must be a boolean.");
  return n;
}

// Edge's window position, Chrome tab ID, CDP target ID and MCP list index
// are distinct. Never infer identity from a title, URL, position or arrival order.
function findTab(context, model, tabId) {
  const targetId = model._tabSessions.get(tabId)?.targetInfo?.targetId;
  if (!targetId)
    return;
  return context.tabs().find(({ page }) =>
    !page.isClosed() && page._connection.toImpl(page).delegate._targetId === targetId);
}

// A page may update its route while CDP attaches. Only numbered takeovers
// can follow such updates, and only inside the site that was approved.
function matchesApprovedUrl(actual, approved, exact) {
  if (actual === approved) return true;
  if (exact) return false;
  try {
    return new URL(openUrl({ url: actual })).origin === new URL(approved).origin;
  } catch {
    return false;
  }
}

// The extension acknowledges an append before Playwright finishes attaching.
// Wait for the matching page event only when the tab isn't registered yet.
function waitForTab(context, browserContext, model, tabId, signal, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const finish = (error, tab) => {
      clearTimeout(timer);
      browserContext.off("page", check);
      browserContext.off("close", closed);
      model.attachEvents?.off("failed", failed);
      signal?.removeEventListener("abort", cancelled);
      if (error) reject(error);
      else resolve(tab);
    };
    const closed = () => finish(new Error("The Edge Pilot connection closed."));
    const failed = (id, error) => { if (id === tabId) finish(error); };
    const cancelled = () => finish(new Error("Edge tab takeover cancelled."));
    const check = () => {
      try {
        if (signal?.aborted) return cancelled();
        const tab = findTab(context, model, tabId);
        if (tab) finish(null, tab);
      } catch (error) {
        finish(error);
      }
    };
    const timer = setTimeout(() => finish(new Error("Timed out attaching the approved Edge tab.")), timeout);
    browserContext.on("page", check);
    browserContext.on("close", closed);
    model.attachEvents?.on("failed", failed);
    if (model.attachErrors?.has(tabId)) return finish(model.attachErrors.get(tabId));
    signal?.addEventListener("abort", cancelled, { once: true });
    check();
  });
}

async function takeoverTab(backend, connection, number, first, started, signal, openUrl, force = false) {
  const model = connection?.model;
  if (!force) return selectTab(backend, connection, number, first, started, signal, openUrl, false);
  if (openUrl || !model?.canTransfer)
    throw new Error("Forced takeover requires Edge Pilot 0.8.0 or newer. Reload the extension and restart MCP.");
  // Only one takeover can be in flight on this dedicated connection.
  let cancellation;
  const cancel = () => cancellation ??= model.request("pilot.cancelTakeover", [])
    .catch(() => ({ outcome: "Could not verify recovery. Check Pilot session ownership." }));
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    return await selectTab(backend, connection, number, first, started, signal, undefined, true);
  } catch (error) {
    const { outcome } = await cancel();
    if (outcome) throw new Error(error.message + " " + outcome);
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

async function selectTab(backend, connection, number, first, started, signal, openUrl, force) {
  const context = backend._context;
  const model = connection?.model;
  if (!model || !context || backend._disconnected)
    throw new Error("An active, dedicated Edge Pilot extension connection is required.");
  signal?.throwIfAborted();
  backend._idleTimer?.poke();
  const browserContext = await context.ensureBrowserContext();
  signal?.throwIfAborted();
  const approved = first ? model.pilotInitialTab :
    openUrl ? await connection.openTab(openUrl) : await connection.appendTab(number, force);
  if (force && approved?.force !== true)
    throw new Error("Edge Pilot did not acknowledge forced takeover. Reload Pilot 0.8.0 or newer.");
  const ready = performance.now();
  if (!Number.isSafeInteger(approved?.tabId) || !Number.isSafeInteger(approved.windowId))
    throw new Error("Reload Edge Pilot from the configured extension directory and restart MCP.");
  const { tabId, windowId, url } = approved;
  if (openUrl && (approved.openUrl !== openUrl || approved.alreadyShared || new URL(url).origin !== new URL(openUrl).origin))
    throw new Error("The new tab does not match the approved URL.");
  const tab = await waitForTab(context, browserContext, model, tabId, signal);
  signal?.throwIfAborted();
  if (approved.transferId && (!force || tab.crashed || !matchesApprovedUrl(tab.page.url(), url, false)))
    throw new Error("The transferred Edge tab changed before attachment.");
  const verify = [tabId, openUrl ? null : number];
  if (approved.transferId) verify.push(approved.transferId);
  const latest = await model.request("pilot.verifyTab", verify);
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(latest.tabNumber) || latest.tabNumber < 1)
    throw new Error("The Edge tab is no longer available.");
  if (backend._disconnected || latest.tabId !== tabId || latest.windowId !== windowId ||
      tab.crashed || !matchesApprovedUrl(latest.url, url, openUrl) || !matchesApprovedUrl(tab.page.url(), url, openUrl) ||
      findTab(context, model, tabId) !== tab)
    throw new Error("The approved Edge tab changed or is unavailable. Confirm the intended tab.");
  if (approved.transferId) {
    await model.request("pilot.commitTransfer", [tabId, approved.transferId]);
    if (backend._disconnected || findTab(context, model, tabId) !== tab || tab.crashed)
      throw new Error("The Edge tab was detached after transfer.");
  }
  const current = context.currentTab() === tab;
  // No await between identity check and selection. Defer page inspection and
  // WebMCP discovery to the next normal snapshot, without activating the window.
  if (!current)
    context._setCurrentTab(tab);
  const status = openUrl ? "opened" : first ? "connected" : !approved.alreadyShared ? "added" : current ? "current" : "selected";
  const end = performance.now();
  const approval = Math.max(0, Math.min(approved.approvalMs || 0, ready - started));
  const timingMs = {
    connect: Math.round(ready - started - approval),
    approval: Math.round(approval),
    select: Math.round(end - ready),
    total: Math.round(end - started)
  };
  const result = { tabNumber: latest.tabNumber, status, title: context.redactSecrets(latest.title),
    url: context.redactSecrets(latest.url), groupColor: latest.groupColor, timingMs };
  if (approved.transferId) {
    result.transferredFrom = context.redactSecrets(approved.transferredFrom);
    result.transferredFromSessionId = approved.transferredFromSessionId;
  }
  if (!openUrl && (approved.transferId || latest.tabNumber !== number)) result.requestedTabNumber = number;
  return { content: [{ type: "text", text: JSON.stringify(result) }] };
}

module.exports = { schema, openSchema, openUrl, requireWindow, runningEdge, tabNumber, takeoverTab, waitForTab };
