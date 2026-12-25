// Exercise the actual patched MCP server, CDP relay and extension broker.
// Only the browser UI, Chrome APIs and remote page responses are simulated.
import assert from "node:assert/strict";
import test from "node:test";
import "./web-locks.mjs";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";

import { approvalFor } from "../extension/lib/number-approval.mjs";
import { siteAllowed, webUrl, rememberSite } from "../extension/lib/pilot-settings.mjs";
import { openCandidate, createBackgroundTab } from "../extension/lib/open-page.mjs";

const token = crypto.randomUUID();
process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN = token;
Object.defineProperty(globalThis, "localStorage", { configurable: true,
  value: { getItem: key => key === "auth-token" ? token : null } });
const require = createRequire(import.meta.url);
const bundle = require.resolve("playwright-core/lib/coreBundle");
const { ws } = require("playwright-core/lib/utilsBundle");
// Intercept before the platform launcher. Keep the actual query builder and proof.
const source = readFileSync(bundle, "utf8");
const offset = source.indexOf('  if (options.channel !== "msedge"', source.indexOf("function openConnectPageInBrowser("));
assert.ok(offset > 0);
let mockConnect;
const load = compileFunction(source.slice(0, offset) + "return launch(url3, tabGroup).catch(onError);" + source.slice(offset) + `
  init_server2(); init_extensionContextFactory(); init_crExtensionTransport(); init_browserBackend(); init_tools(); init_config2();
  return { createServer, createExtensionBrowser, pilotTarget, findPilotProfile,
    filteredTools, BrowserBackend, resolveCLIConfigForMCP };
`, ["module", "exports", "require", "__filename", "__dirname", "launch"], { filename: bundle });
const core = load({ exports: {} }, {}, createRequire(bundle), bundle, dirname(bundle), (...args) => mockConnect(...args));

function mockExtension(tabs, onRequest, schedule = setTimeout) {
  const noop = async () => {};
  const approvals = new Map();
  const attached = [];
  const labels = new Map();
  const storage = {};
  const settings = {};
  const confirmations = [];
  const removed = [];
  const removeCalls = [];
  let nextGroup = 1000, nextApproval = 501;
  const remove = id => {
    approvals.delete(id);
    removed.forEach(listener => listener(id, { windowId: 4, isWindowClosing: false }));
  };
  function moveTab(tab, index) {
    tabs.splice(tabs.indexOf(tab), 1);
    tabs.splice(index, 0, tab);
    tabs.forEach((item, i) => { item.index = i; });
  }
  const chrome = globalThis.chrome = {
    windows: { getLastFocused: async () => ({ id: 4 }) },
    storage: { local: {
      get: async () => structuredClone(settings),
      set: async values => Object.assign(settings, values)
    }, session: {
      get: async () => storage,
      set: async values => Object.assign(storage, values),
      remove: async key => { delete storage[key]; }
    } },
    tabGroups: {
      get: async id => labels.get(id),
      update: async (id, style) => Object.assign(labels.get(id), style)
    },
    runtime: { sendNativeMessage: async () => ({ ok: true, backup: null }), getURL: path => "chrome-extension://example/" + path, getPlatformInfo: noop },
    action: { setBadgeText: noop, setBadgeBackgroundColor: noop, setTitle: noop },
    tabs: {
      onRemoved: Symbol("onRemoved"),
      ungroup: async ids => {
        for (const id of [ids].flat()) {
          if (approvals.has(id)) continue;
          const tab = tabs.find(t => t.id === id);
          assert.ok(tab);
          const previous = tab.groupId;
          tab.groupId = -1;
          if (!tabs.some(t => t.groupId === previous)) labels.delete(previous);
        }
      },
      move: async (id, { index }) => {
        const tab = tabs.find(t => t.id === id);
        moveTab(tab, index);
        return structuredClone(tab);
      },
      group: async ({ groupId, tabIds }) => {
        assert.equal(tabIds.length, 1);
        const tab = tabs.find(t => t.id === tabIds[0]);
        const id = groupId ?? nextGroup++;
        if (groupId === undefined) labels.set(id, { id, color: "grey", windowId: tab.windowId });
        else {
          assert.ok(labels.has(id));
          assert.equal(labels.get(id).windowId, tab.windowId);
          // Edge groups are contiguous. Simulate insertion on the nearest side.
          const members = tabs.filter(t => t.groupId === id);
          if (tab.index < members[0].index) moveTab(tab, members[0].index - 1);
          else if (tab.index > members.at(-1).index) moveTab(tab, members.at(-1).index + 1);
        }
        const previous = tab.groupId;
        tab.groupId = id;
        if (previous >= 0 && !tabs.some(t => t.groupId === previous)) labels.delete(previous);
        return id;
      },
      query: async query => {
        if (query.groupId !== undefined) return tabs.filter(t => t.groupId === query.groupId);
        assert.ok(query.windowId === 4 || query.lastFocusedWindow || !Object.keys(query).length, "avoid scanning unrelated windows");
        return structuredClone(tabs);
      },
      get: async id => structuredClone(approvals.get(id) ?? tabs.find(tab => tab.id === id)),
      create: async options => {
        assert.equal(options.active, false);
        assert.equal(options.windowId, 4);
        if (options.url.startsWith("https://")) {
          const tab = { ...options, id: 900 + tabs.length, title: "Same", index: tabs.length };
          tabs.push(tab);
          return structuredClone(tab);
        }
        const nonce = new URL(options.url).searchParams.get("appendRequest");
        assert.ok(nonce);
        const tab = { ...options, id: nextApproval++ };
        approvals.set(tab.id, tab);
        setImmediate(async () => {
          const sender = { tab, frameId: 0, url: tab.url };
          const { tab: candidate, proof, relayUrl, number, openUrl, force } = await broker.appendApproval(sender, nonce);
          const request = openUrl ? ["open", relayUrl, openUrl] : ["append", relayUrl, number];
          if (force) request.push(true);
          const mode = await approvalFor(candidate, proof, request);
          if (mode === "remember") confirmations.push(candidate.url);
          await onRequest?.(candidate);
          await broker.appendApproval(sender, nonce, [candidate.id], mode === "automatic", mode === "remember", force).catch(() => {});
        });
        return tab;
      },
      remove: async id => { removeCalls.push(id); assert.ok(approvals.has(id)); remove(id); }
    },
    debugger: {
      getTargets: async () => [], detach: noop,
      attach: async ({ tabId }) => attached.push(tabId),
      async sendCommand({ tabId }, method, params) {
        const tab = tabs.find(t => t.id === tabId);
        // Edge can assign a different ID to the top-level frame and the tab target.
        const targetId = "target-" + tabId;
        if (method === "Target.getTargetInfo")
          return { targetInfo: { type: "page", browserContextId: "default", targetId, url: tab.url, title: tab.title, attached: true } };
        if (method === "Page.createIsolatedWorld") {
          const owned = registry.ownedTab(tabId);
          for (const [id, name] of [[1, ""], [2, params.worldName]]) {
            owned?.didReceiveDebuggerEvent({ tabId }, "Runtime.executionContextCreated", {
              context: { id, name, origin: "https://example.test", auxData: { frameId: "frame-" + tabId, isDefault: id === 1 } }
            });
          }
          return { executionContextId: 2 };
        }
        if (method === "Runtime.evaluate")
          return { result: { type: "object", objectId: "utility-" + tabId } };
        if (method === "Runtime.callFunctionOn")
          return { result: { type: "string", value: tab.title ?? "Example" } };
        if (method === "Page.getFrameTree")
          return { frameTree: { frame: { id: "frame-" + tabId, loaderId: "L", url: tab.url, securityOrigin: "https://example.test", mimeType: "text/html" } } };
        return {};
      }
    }
  };
  const background = readFileSync(new URL("../extension/lib/background.mjs", import.meta.url), "utf8");
  const classes = background.slice(background.indexOf("//#region"), background.indexOf("new Extension();"));
  const { ConnectionBroker, TabRegistry, TabPicker, TabGroupManager } = compileFunction(
    classes + "\nreturn { ConnectionBroker, TabRegistry, TabPicker, TabGroupManager };", [
      "chrome", "WebSocket", "siteAllowed", "webUrl", "rememberSite", "openCandidate", "createBackgroundTab", "setTimeout"
    ])(chrome, ws, siteAllowed, webUrl, rememberSite, openCandidate, createBackgroundTab, schedule);
  const listeners = {
    add(event, listener) { if (event === chrome.tabs.onRemoved) removed.push(listener); },
    setEnabled() {}
  };
  const registry = new TabRegistry(listeners);
  const groups = new TabGroupManager(registry, listeners);
  const broker = new ConnectionBroker(registry, groups, new TabPicker(registry, groups), listeners);
  const restartGroups = () => new TabGroupManager(registry, listeners).ready;
  return { attached, labels, groups, registry, storage, settings, approvals, confirmations,
    remove, removeCalls, restartGroups, broker, async connect(url, tabGroup) {
    assert.equal(url.hostname, "fhdncmdehkeaofpchfpaecgmgbipajol");
    await groups.ready;
    const query = url.searchParams;
    assert.equal(query.get("background"), "true");
    assert.equal(query.get("protocolVersion"), this.manual ? "2" : query.has("force") ? "4" : "3");
    assert.equal(query.has("token"), false);
    assert.equal(url.href.includes(token), false);
    const proof = query.get("pilotProof");
    query.delete("pilotProof");
    const number = query.has("targetTabNumber") ? Number(query.get("targetTabNumber")) : undefined;
    const openUrl = query.get("openUrl") ?? undefined;
    const targetUrl = query.get("targetUrl") ?? undefined;
    approvals.set(500, { id: 500, windowId: 4, url: chrome.runtime.getURL("connect.html?" + query) });
    if (this.manual) {
      assert.equal(proof, null);
      await broker.request(500, query.get("mcpRelayUrl"));
      assert.deepEqual(attached, []);
      return broker.connect(500, { clientName: "mock", background: true, tabGroup },
        { tabIds: [tabs[1].id] });
    }
    const force = query.get("force") === "true";
    const { candidate } = await broker.request(500, query.get("mcpRelayUrl"), number, targetUrl, openUrl, force);
    if (this.cancelApproval) return remove(500);
    if (number) assert.equal(candidate.id, tabs[number - 1].id);
    const mode = await approvalFor(candidate, proof, ["connect", query.toString()]);
    if (mode === "remember") confirmations.push(candidate.url);
    await broker.connect(500, { clientName: "mock", background: true, tabGroup }, {
      targetTabNumber: number, openUrl, targetUrl, force, tabIds: [candidate.id], expectedUrl: candidate.url,
      expectedWindowId: candidate.windowId, automatic: mode === "automatic", remember: mode === "remember"
    });
  } };
}

test("numbered labels leave pinned tabs and personal groups alone and never authorize a dragged tab", async () => {
  const tabs = [{ id: 1, pinned: true }, { id: 2, groupId: 17 }, { id: 3 }, { id: 4 }];
  const { labels, groups, registry } = mockExtension(tabs);
  await groups.ready;
  labels.set(17, { id: 17, color: "red", title: "Personal" });
  const session = { options: { clientName: "test", tabGroup: {} } };
  groups.register(session, true);
  for (const tab of tabs.slice(0, 3)) await groups._moveIntoGroup(tab, session);
  assert.equal(tabs[0].groupId, undefined);
  assert.deepEqual(labels.get(17), { id: 17, color: "red", title: "Personal" });
  assert.equal(tabs[1].groupId, 17);
  assert.equal(labels.get(tabs[2].groupId).color, "green");
  await groups._onTabChangedGroup({ ...tabs[3], groupId: tabs[2].groupId });
  assert.equal(registry.ownerOf(4), undefined);
  await groups.release(session);
  assert.equal(tabs[0].groupId, undefined);
  assert.equal(tabs[1].groupId, 17);
  assert.equal(tabs[2].groupId, -1);
  assert.equal(labels.get(17).title, "Personal");
});

test("disconnect ungroups the session and reconnect starts with only the requested tab", async () => {
  const tabs = [7, 9].map((id, index) => ({ id, index, windowId: 4 }));
  const { labels, groups, storage, registry } = mockExtension(tabs);
  await groups.ready;
  const session = { options: { clientName: "test", tabGroup: { color: "blue", title: "Custom" } } };
  groups.register(session, true);
  for (const tab of tabs) await groups._moveIntoGroup(tab, session);
  const id = tabs[0].groupId;
  assert.equal(tabs[1].groupId, id);
  assert.equal(labels.size, 1);
  await groups.release(session);
  assert.deepEqual(storage.pilotGroupCleanup, []);
  assert.equal(labels.size, 0);
  assert.deepEqual(tabs.map(tab => [tab.id, tab.groupId]), [[7, -1], [9, -1]]);
  groups.register(session, true);
  registry.claim(tabs[1], session, { announce: false });
  await registry.ownedTab(9).label;
  assert.deepEqual(registry.tabIdsOf(session), [9]);
  assert.equal(labels.size, 1);
  const newId = tabs[1].groupId;
  assert.notEqual(newId, id);
  assert.equal(tabs[0].groupId, -1);
  assert.deepEqual(labels.get(newId), { id: newId, windowId: 4, color: "blue", title: "Custom" });
  assert.deepEqual(storage.pilotGroupCleanup, [{ groupId: newId }]);
});

test("separate connections keep their own group and append only inside its window", async () => {
  const tabs = [1, 2, 3, 4, 5].map((id, index) => ({ id, index, windowId: id === 5 ? 6 : 4 }));
  const { labels, groups, storage } = mockExtension(tabs);
  await groups.ready;
  const first = { options: { clientName: "mock", tabGroup: {} } };
  const second = { options: { clientName: "mock", tabGroup: {} } };
  groups.register(first, true);
  groups.register(second, true);
  const [a, b, c, d, otherWindow] = tabs;
  await Promise.all([groups._moveIntoGroup(a, first), groups._moveIntoGroup(b, second),
    groups._moveIntoGroup(c, first), groups._moveIntoGroup(d, second)]);
  await groups._moveIntoGroup(otherWindow, first);
  assert.deepEqual(tabs.map(tab => tab.id), [1, 3, 2, 4, 5]);
  assert.equal(a.groupId, c.groupId);
  assert.equal(b.groupId, d.groupId);
  assert.notEqual(a.groupId, b.groupId);
  assert.equal(otherWindow.groupId, undefined);
  assert.equal(labels.size, 2);
  await groups.release(first);
  assert.deepEqual(tabs.map(tab => tab.id), [1, 3, 2, 4, 5]);
  assert.equal(a.groupId, -1);
  assert.equal(c.groupId, -1);
  assert.equal(b.groupId, d.groupId);
  assert.equal(labels.get(b.groupId).color, "blue");
  assert.equal(labels.size, 1);
  assert.deepEqual(storage.pilotGroupCleanup, [{ groupId: b.groupId }]);
});

test("reclaiming old single-tab labels merges only requested tabs and ignores intermediate ungroup events", async () => {
  const tabs = [1, 2, 3].map((id, index) => ({ id, index, windowId: 4, groupId: 100 + id }));
  const { labels, groups, registry } = mockExtension(tabs);
  await groups.ready;
  for (const tab of tabs)
    labels.set(tab.groupId, { id: tab.groupId, color: "grey", title: "Playwright · test", windowId: 4 });
  const session = { options: { clientName: "test", tabGroup: {} } };
  groups.register(session, true);
  const [a, b, c] = tabs;
  registry.claim(a, session, { announce: false });
  await registry.ownedTab(a.id).label;
  registry.claim(c, session, { announce: false });
  await groups._onTabChangedGroup({ ...c, groupId: -1 });
  assert.deepEqual(registry.tabIdsOf(session), [1, 3]);
  assert.deepEqual(tabs.map(tab => tab.id), [1, 3, 2]);
  assert.equal(c.groupId, a.groupId);
  assert.equal(labels.get(b.groupId).color, "grey");
  assert.equal(labels.size, 2);
});

test("manual selection still shares a group and explicit grouping opt-out is respected", async () => {
  const tabs = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const { groups, labels } = mockExtension(tabs);
  await groups.ready;
  const manual = { options: { clientName: "manual", tabGroup: {} } };
  const disabled = { options: { clientName: "none" } };
  groups.register(manual);
  groups.register(disabled, true);
  await groups._moveIntoGroup(tabs[0], manual);
  await groups._moveIntoGroup(tabs[1], manual);
  await groups._moveIntoGroup(tabs[2], disabled);
  assert.equal(labels.size, 1);
  assert.equal(tabs[0].groupId, tabs[1].groupId);
  assert.equal(tabs[2].groupId, undefined);
});

async function setup(t, tabs, onRequest, options = {}, extension = mockExtension(tabs, onRequest)) {
  const config = await core.resolveCLIConfigForMCP({ extension: true, browser: "msedge", background: true }, {});
  const tools = core.filteredTools(config);
  let backend;
  let browser;
  mockConnect = async function(url, group) {
    assert.deepEqual(JSON.parse(JSON.stringify(group)), {});
    await extension.connect(url, group);
  };
  const server = core.createServer("pilot-test", "1", {
    toolSchemas: tools.map(tool => tool.schema),
    async create() {
      browser = await core.createExtensionBrowser("extension://msedge/mock?executablePath=/mock-only", { clientName: "test", tabGroup: {}, background: true, ...options });
      backend = new core.BrowserBackend(config, browser.contexts()[0], tools);
      return backend;
    }
  }, Promise.resolve(), false);
  const replies = new Map();
  const transport = { async start() {}, async close() {}, async send(msg) { replies.get(msg.id)?.(msg); } };
  await server.connect(transport);
  t.after(async () => {
    await browser?.close();
    await server.close();
  });
  let id = 0;
  const rpc = (method, params) => new Promise(resolve => {
    replies.set(++id, msg => { replies.delete(msg.id); resolve(msg.result ?? msg.error); });
    transport.onmessage({ jsonrpc: "2.0", id, method, params });
  });
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  const listing = await rpc("tools/list", {});
  assert.equal(listing.tools.filter(tool => tool.name === "browser_takeover_tab").length, 1);
  const call = tabNumber => rpc("tools/call", { name: "browser_takeover_tab", arguments: { tabNumber } });
  assert.equal(listing.tools.filter(tool => tool.name === "browser_open_tab").length, 1);
  const open = url => rpc("tools/call", { name: "browser_open_tab", arguments: { url } });
  const tool = (name, args) => rpc("tools/call", { name, arguments: args });
  const force = tabNumber => tool("browser_takeover_tab", { tabNumber, force: true });
  return { call, open, extension, tool, force, backend: () => backend, browser: () => browser };
}

test("take 1 then 3: move the approved tab to 2, report it and resolve the next number in the new order", {timeout: 10000}, async t => {
  const tabs = [81, 13, 99].map((id, index) => ({ id, index, windowId: 4, title: "Same", url: "https://example.test/item" }));
  tabs[1].active = true;
  let request;
  const { call, extension, backend, browser } = await setup(t, tabs, tab => request?.(tab));
  const check = async (n, status, position = n) => {
    const intended = tabs[n - 1];
    const response = await call(n);
    assert.ok(!response.isError, JSON.stringify(response));
    const result = JSON.parse(response.content[0].text);
    assert.equal(result.status, status);
    assert.equal(result.groupColor, "green");
    assert.equal(result.tabNumber, position);
    if (n !== position) assert.equal(result.requestedTabNumber, n);
    const current = backend()._context.currentTab().page;
    assert.equal(current._connection.toImpl(current).delegate._targetId, "target-" + intended.id);
    assert.equal(tabs[position - 1].id, intended.id);
    assert.equal(tabs.find(tab => tab.active).id, 13);
  };
  assert.equal((await call(0)).isError, true);
  assert.equal(browser(), undefined);
  await check(1, "connected");
  request = async () => assert.match((await call(3)).content[0].text, /in progress/);
  await check(3, "added", 2);
  assert.deepEqual(tabs.map(tab => tab.id), [81, 99, 13]);
  assert.equal(tabs[0].groupId, tabs[1].groupId);
  assert.equal(tabs[2].groupId, undefined);
  assert.deepEqual([...extension.labels.values()].map(g => g.title), ["Playwright · mock"]);
  assert.deepEqual(extension.storage.pilotGroupCleanup, [{ groupId: tabs[0].groupId }]);
  await check(2, "current");
  await check(1, "selected");
  request = () => { tabs[2].pendingUrl = "https://example.test/moving"; };
  assert.match((await call(3)).content[0].text, /changed or is no longer available/);
  await check(1, "current");
  request = undefined;
  delete tabs[2].pendingUrl;
  await check(3, "added");
  assert.deepEqual(extension.attached, [81, 99, 13]);
  assert.equal(extension.labels.size, 1);
  assert.ok(tabs.every(tab => tab.groupId === tabs[0].groupId));
});

test("a tab to the left joins the end of the same group, preserving existing order", { timeout: 10000 }, async t => {
  const tabs = [1, 2, 3, 4, 5].map((id, index) => ({ id, index, windowId: 4, url: "https://example.test/" }));
  const { call, extension } = await setup(t, tabs);
  for (const n of [3, 5, 1]) {
    const result = await call(n);
    assert.ok(!result.isError, JSON.stringify(result));
    assert.equal(JSON.parse(result.content[0].text).groupColor, "green");
  }
  assert.deepEqual(tabs.map(tab => tab.id), [2, 3, 5, 1, 4]);
  assert.equal(extension.labels.size, 1);
  assert.deepEqual(extension.attached, [3, 5, 1]);
});

test("route changes before grouping keep the approved tab, a replaced tab or different site does not", { timeout: 10000 }, async t => {
  const tabs = [1, 2, 3].map((id, index) => ({ id, index, windowId: 4, url: "https://example.test/" }));
  const { call, extension } = await setup(t, tabs, () => {
    if (action === "replace") tabs[2].id = 4;
    if (action === "redirect") tabs[2].url = "https://other.test/";
    if (action === "route") tabs[2].url = "https://example.test/#/orders";
  });
  let action = "replace";
  await call(1);
  assert.equal((await call(3)).isError, true);
  action = "redirect";
  assert.equal((await call(3)).isError, true);
  assert.deepEqual(extension.attached, [1]);
  assert.equal(tabs[2].groupId, undefined);
  tabs[2].url = "https://example.test/";
  action = "route";
  const result = JSON.parse((await call(3)).content[0].text);
  assert.equal(result.url, "https://example.test/#/orders");
  assert.equal(result.tabNumber, 2);
  assert.deepEqual(extension.attached, [1, 4]);
  assert.deepEqual(tabs.map(tab => tab.id), [1, 4, 2]);
});

test("opening after takeover appends next to the first tab and keeps unrelated tabs in order", { timeout: 10000 }, async t => {
  const tabs = [1, 2, 3].map((id, index) => ({ id, index, windowId: 4, url: "https://example.test/" }));
  const { call, open, extension } = await setup(t, tabs);
  assert.equal(JSON.parse((await call(1)).content[0].text).status, "connected");
  const result = JSON.parse((await open("https://example.test/new")).content[0].text);
  assert.equal(result.status, "opened");
  assert.equal(result.tabNumber, 2);
  assert.deepEqual(tabs.map(tab => tab.id), [1, 903, 2, 3]);
  assert.equal(tabs[0].groupId, tabs[1].groupId);
  assert.equal(extension.labels.size, 1);
});

for (const pilotMode of ["auto", "remember"]) {
  test("MCP opens new background tabs on first use and in-session with " + pilotMode, { timeout: 10000 }, async t => {
    const url = "https://example.test/item?q=1#part";
    const original = { id: 18, index: 0, windowId: 4, url, active: true, title: "Same" };
    const tabs = [structuredClone(original)];
    const { call, open, extension, backend, browser } = await setup(t, tabs);
    if (pilotMode === "remember") Object.assign(extension.settings, { pilotMode, pilotRememberedOrigins: [] });
    assert.equal((await open("file:///tmp/no")).isError, true);
    assert.equal(browser(), undefined);
    for (const next of [url, url, "https://second.test/"]) {
      const result = await open(next);
      assert.ok(!result.isError, JSON.stringify(result));
      const receipt = JSON.parse(result.content[0].text);
      assert.equal(receipt.status, "opened");
      assert.equal(receipt.tabNumber, tabs.length);
      assert.equal(receipt.url, next);
      const current = backend()._context.currentTab().page;
      assert.equal(current._connection.toImpl(current).delegate._targetId, "target-" + tabs.at(-1).id);
      assert.deepEqual(tabs[0], original);
      assert.equal(extension.approvals.size, 0);
      assert.equal(tabs.at(-1).active, false);
    }
    assert.equal(tabs.length, 4);
    assert.equal(extension.labels.size, 1);
    assert.ok(tabs.slice(1).every(tab => tab.groupId === tabs[1].groupId));
    assert.deepEqual(extension.attached, [901, 902, 903]);
    assert.deepEqual(extension.confirmations, pilotMode === "auto" ? [] : [url, "https://second.test/"]);
    assert.equal(JSON.parse((await call(2)).content[0].text).status, "selected");
    assert.deepEqual(tabs[0], original);
  });
}

test("cancelling the first approval ends the request immediately and permits an explicit retry", { timeout: 4000 }, async t => {
  const tabs = [{ id: 77, windowId: 4, index: 0, url: "https://example.test/" }];
  const { call, extension, browser } = await setup(t, tabs);
  extension.cancelApproval = true;
  const response = await call(1);
  assert.equal(response.isError, true);
  assert.match(response.content[0].text, /approval page closed/);
  assert.equal(browser(), undefined);
  assert.equal(extension.registry.isReserved(500), false);
  assert.deepEqual(extension.broker.status(), []);
  assert.deepEqual(extension.attached, []);
  extension.cancelApproval = false;
  assert.equal(JSON.parse((await call(1)).content[0].text).status, "connected");
  assert.deepEqual(extension.attached, [77]);
});

test("losing the current tab blocks page commands until a tab is explicitly chosen", { timeout: 5000 }, async t => {
  const tabs = [71, 32].map((id, index) => ({ id, windowId: 4, index, url: "https://example.test/" + id }));
  const { call, tool, extension, backend } = await setup(t, tabs);
  await call(1);
  await call(2);
  const context = backend()._context;
  const closed = once(context.currentTab().page, "close");
  extension.remove(tabs.pop().id);
  await closed;
  assert.equal(context.currentTab(), undefined);
  const reply = await tool("browser_snapshot", {});
  assert.equal(reply.isError, true);
  assert.match(reply.content[0].text, /closed or detached/);
  assert.equal(context.currentTab(), undefined);
  assert.equal(tabs.length, 1);
  const list = await tool("browser_tabs", { action: "list" });
  assert.ok(!list.isError, JSON.stringify(list));
  assert.match(list.content[0].text, /Current tab was closed/);
  assert.equal(context.currentTab(), undefined);
  assert.equal(JSON.parse((await call(1)).content[0].text).status, "selected");
  assert.equal(context.currentTab().page.url(), tabs[0].url);
  assert.deepEqual(extension.attached, [71, 32]);
});

test("profile lookup prefers the last profile with Pilot and skips a stock-only profile", async t => {
  const dir = mkdtempSync(join(tmpdir(), "pilot-profile-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const local = "fhdncmdehkeaofpchfpaecgmgbipajol";
  const stock = "mmlmfjhmonkocbjadbfplnigmagldckm";
  mkdirSync(join(dir, "Default", "Extensions", stock), { recursive: true });
  assert.equal(await core.findPilotProfile(dir), undefined);
  mkdirSync(join(dir, "Profile 2", "Extensions", local), { recursive: true });
  mkdirSync(join(dir, "Profile 7"));
  const prefs = { extensions: { settings: { [local]: { state: 1 } } } };
  writeFileSync(join(dir, "Profile 7", "Secure Preferences"), JSON.stringify(prefs));
  assert.equal(await core.findPilotProfile(dir), "Profile 2");
  writeFileSync(join(dir, "Local State"), JSON.stringify({ profile: { last_used: "Profile 7" } }));
  assert.equal(await core.findPilotProfile(dir), "Profile 7");
});

test("a first URL request passes the complete signed target and only attaches a unique match", { timeout: 5000 }, async t => {
  const url = "https://example.test/items?filter=01#results";
  const tabs = [url, url + "2"].map((url, index) => ({ id: index + 1, windowId: 4, index, url }));
  const { tool, extension } = await setup(t, tabs);
  const response = await tool("browser_tabs", { action: "list", targetUrl: url });
  assert.ok(!response.isError, JSON.stringify(response));
  assert.deepEqual(extension.attached, [1]);
  assert.ok(response.content[0].text.includes(url));
});

test("an ambiguous URL leaves all tabs untouched", { timeout: 5000 }, async t => {
  const url = "https://example.test/items?filter=01#results";
  const tabs = [1, 2].map((id, index) => ({ id, windowId: 4, index, url }));
  const { tool, extension } = await setup(t, tabs);
  const response = await tool("browser_tabs", { action: "list", targetUrl: url });
  assert.equal(response.isError, true);
  assert.match(response.content[0].text, /exactly one available/);
  assert.deepEqual(extension.attached, []);
});

test("an untargeted request shares only the manually chosen page", { timeout: 5000 }, async t => {
  const tabs = [10, 20].map((id, index) => ({ id, index, windowId: 4, url: "https://example.test/" + id }));
  const { tool, extension } = await setup(t, tabs);
  extension.manual = true;
  const result = await tool("browser_tabs", { action: "list" });
  assert.ok(!result.isError, JSON.stringify(result));
  assert.deepEqual(extension.attached, [20]);
  assert.ok(result.content[0].text.includes(tabs[1].url));
});

test("legacy list, append and select retain independent window numbers and shared indices", { timeout: 5000 }, async t => {
  const tabs = [10, 20, 30].map((id, index) => ({ id, index, windowId: 4, url: "https://example.test/" + id }));
  const { tool, extension, backend } = await setup(t, tabs);
  for (const args of [{ action: "list", targetTabNumber: 3 }, { action: "list", appendTabNumber: 1 }]) {
    const result = await tool("browser_tabs", args);
    assert.ok(!result.isError, JSON.stringify(result));
  }
  const context = backend()._context;
  if (context.tabs().length < 2) await once(backend()._browserContext, "page");
  assert.equal(context.currentTab().page.url(), "https://example.test/30");
  const selected = await tool("browser_tabs", { action: "select", index: 1 });
  assert.ok(!selected.isError, JSON.stringify(selected));
  assert.equal(context.currentTab().page.url(), "https://example.test/10");
  assert.deepEqual(extension.attached, [30, 10]);
  for (const action of ["new", "close"])
    assert.equal((await tool("browser_tabs", { action })).isError, true);
  assert.equal(tabs.length, 3);
});

for (const flag of ["resumeSession", "closeTabsOnDisconnect"]) {
  test("Pilot rejects " + flag + " before launching an approval page", { timeout: 5000 }, async t => {
    const { call, extension } = await setup(t, [], undefined, { [flag]: true });
    const result = await call(1);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /does not resume/);
    assert.deepEqual(extension.attached, []);
    assert.equal(extension.approvals.size, 0);
  });
}

for (const mode of ["Disconnect", "MCP shutdown"]) {
  test(mode + " ungroups a takeover and a newly opened page without closing or reordering tabs", { timeout: 5000 }, async t => {
    const tabs = [81, 13, 99].map((id, index) => ({ id, index, windowId: 4, url: "https://example.test/" + id }));
    const { call, open, extension, browser } = await setup(t, tabs);
    await call(1);
    await call(3);
    await open("https://example.test/new");
    const before = tabs.map(tab => tab.id);
    assert.deepEqual(before, [81, 99, 903, 13]);
    assert.equal(extension.labels.size, 1);
    const approvals = [...extension.removeCalls];
    if (mode === "Disconnect") {
      await extension.broker.disconnect(extension.broker.status()[0].id);
    } else {
      await browser().close();
      for (let i = 0; i < 100 && extension.storage.pilotGroupCleanup.length; ++i)
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.deepEqual(extension.broker.status(), []);
    assert.deepEqual(extension.removeCalls, approvals);
    assert.deepEqual(tabs.map(tab => tab.id), before);
    assert.ok(tabs.every(tab => !(tab.groupId >= 0)));
    assert.equal(extension.labels.size, 0);
    assert.deepEqual(extension.storage.pilotGroupCleanup, []);
  });
}

test("disconnect preserves an adopted personal group and releases only Pilot additions", async () => {
  const tabs = [1, 2, 3].map((id, index) => ({ id, index, windowId: 4, groupId: id === 3 ? -1 : 18 }));
  const { labels, groups } = mockExtension(tabs);
  await groups.ready;
  const original = { id: 18, windowId: 4, title: "Personal", color: "red" };
  labels.set(18, { ...original });
  const session = { options: { clientName: "test", tabGroup: { title: "Shared" } } };
  groups.register(session);
  await groups.adopt(18, session);
  for (const tab of tabs) await groups._moveIntoGroup(tab, session);
  assert.equal(labels.get(18).title, "Shared");
  assert.equal(tabs[2].groupId, 18);
  await groups.release(session);
  assert.deepEqual(labels.get(18), original);
  assert.deepEqual(tabs.map(tab => tab.groupId), [18, 18, -1]);
});

test("disconnect while grouping is queued still releases the final group", async () => {
  const tabs = [{ id: 1, windowId: 4 }];
  const { groups, labels, storage } = mockExtension(tabs);
  await groups.ready;
  const session = { options: { clientName: "test", tabGroup: {} } };
  groups.register(session, true);
  await Promise.all([groups._moveIntoGroup(tabs[0], session), groups.release(session)]);
  assert.equal(tabs[0].groupId, -1);
  assert.equal(labels.size, 0);
  assert.deepEqual(storage.pilotGroupCleanup, []);
});

test("worker recovery leaves moved tabs and unclaimed legacy group members intact", async () => {
  const tabs = [1, 2, 3, 4].map((id, index) => ({ id, index, windowId: 4, groupId: id <= 2 ? 17 : -1 }));
  const { groups, labels, storage, restartGroups } = mockExtension(tabs);
  await groups.ready;
  labels.set(17, { id: 17, title: "Playwright · test", color: "grey", windowId: 4 });
  const first = { options: { clientName: "test", tabGroup: {} } };
  const second = { options: { clientName: "second", tabGroup: {} } };
  groups.register(first, true);
  groups.register(second, true);
  await groups._moveIntoGroup(tabs[0], first);
  await groups._moveIntoGroup(tabs[2], second);
  await groups._moveIntoGroup(tabs[3], second);
  labels.set(42, { id: 42, title: "Personal", color: "orange", windowId: 4 });
  tabs[3].groupId = 42;
  await restartGroups();
  assert.deepEqual(tabs.map(tab => tab.groupId), [-1, 17, -1, 42]);
  assert.equal(labels.get(17).color, "grey");
  assert.equal(labels.get(42).title, "Personal");
  assert.equal(storage.pilotGroupCleanup, undefined);
});

test("a drag during disconnect retries against the new membership and keeps the moved tab in its personal group", async () => {
  const tabs = [14, 15].map((id, index) => ({ id, index, windowId: 4 }));
  const { groups, labels, removeCalls } = mockExtension(tabs);
  await groups.ready;
  const session = { options: { clientName: "test", tabGroup: {} } };
  groups.register(session, true);
  for (const tab of tabs) await groups._moveIntoGroup(tab, session);
  const ungroup = chrome.tabs.ungroup;
  const calls = [];
  chrome.tabs.ungroup = async ids => {
    calls.push(ids);
    if (calls.length === 1) {
      labels.set(12, { id: 12, color: "blue", title: "Personal", windowId: 4 });
      tabs[1].groupId = 12;
      throw new Error("Tabs cannot be edited right now (user may be dragging a tab).");
    }
    await ungroup(ids);
  };
  await groups.release(session);
  assert.deepEqual(calls, [[14, 15], [14]]);
  assert.deepEqual(tabs.map(tab => tab.groupId), [-1, 12]);
  assert.deepEqual(removeCalls, []);
});

const numberedTabs = () => [11, 12, 13, 14, 15].map((id, index) =>
  ({ id, index, windowId: 4, groupId: -1, title: "Same", url: "https://example.test/page?id=" + id }));
function success(response) {
  assert.ok(!response.isError, JSON.stringify(response));
  return JSON.parse(response.content[0].text);
}
const anotherClient = (t, tabs, extension) => setup(t, tabs, undefined, {}, extension);

for (const initial of [true, false]) {
  test((initial ? "first" : "append") + " forced takeover transfers one tab, preserving both live clients", { timeout: 8000 }, async t => {
    const tabs = numberedTabs();
    const [target, retained, , other] = tabs;
    const a = await setup(t, tabs);
    success(await a.call(1));
    success(await a.call(2));
    const original = a.backend()._context.currentTab();
    const { registry, broker, confirmations, labels, groups } = a.extension;
    const from = registry.ownerOf(target.id);
    const sourceGroup = retained.groupId;
    const b = await anotherClient(t, tabs, a.extension);
    if (!initial) {
      success(await b.call(4));
      assert.equal((await b.call(1)).isError, true);
      assert.equal(registry.ownerOf(target.id), from);
      assert.equal((await b.tool("browser_takeover_tab", { tabNumber: 1, force: false })).isError, true);
    }
    const result = success(await b.force(1));
    assert.equal(result.transferredFrom, "mock");
    assert.equal(result.transferredFromSessionId, from.id);
    assert.equal(result.requestedTabNumber, 1);
    assert.equal(result.tabNumber, initial ? 1 : 4);
    assert.equal(result.status, initial ? "connected" : "added");
    assert.deepEqual(confirmations, []);
    const dest = registry.ownerOf(target.id);
    assert.notEqual(from, dest);
    assert.deepEqual(registry.tabIdsOf(from), [12]);
    assert.ok(!registry.isMoving(target.id));
    assert.notEqual(target.groupId, sourceGroup);
    assert.equal(result.groupColor, labels.get(target.groupId).color);
    assert.equal(retained.groupId, sourceGroup);
    if (!initial) {
      assert.equal(target.groupId, other.groupId);
      assert.deepEqual(tabs.map(t => t.id), [12, 13, 14, 11, 15]);
    }
    assert.equal(a.backend()._context.currentTab(), original);
    assert.equal(success(await a.call(retained.index + 1)).status, "current");
    const newGroup = target.groupId;
    await broker.disconnect(from.id);
    await groups._onTabChangedGroup({ ...target, groupId: -1 });
    assert.equal(target.groupId, newGroup);
    assert.equal(registry.ownerOf(target.id), dest);
    assert.equal(success(await b.call(target.index + 1)).status, "current");
    assert.equal(success(await b.force(target.index + 1)).transferredFrom, undefined);
    assert.equal(tabs.length, 5);
    await broker.disconnect(dest.id);
    assert.equal(labels.size, 0);
  });
}

test("last page transferred, old client pauses and may explicitly select another page", { timeout: 7000 }, async t => {
  const tabs = numberedTabs();
  const a = await setup(t, tabs);
  const b = await anotherClient(t, tabs, a.extension);
  success(await a.force(4));
  const oldGroup = tabs[3].groupId;
  const closed = once(a.backend()._context.currentTab().page, "close");
  success(await b.call(1));
  const receipt = success(await b.force(4));
  assert.equal(receipt.tabNumber, 2);
  assert.equal(receipt.requestedTabNumber, 4);
  assert.deepEqual(tabs.map(tab => tab.id), [11, 14, 12, 13, 15]);
  await closed;
  assert.equal(a.backend()._context.currentTab(), undefined);
  assert.equal((await a.tool("browser_snapshot", {})).isError, true);
  assert.ok(!a.extension.labels.has(oldGroup));
  assert.equal(success(await a.call(5)).status, "added");
  assert.notEqual(tabs[4].groupId, tabs[1].groupId);
  assert.equal(success(await b.call(2)).url, "https://example.test/page?id=14");
});

test("remember-mode approval and same-name owner change during approval", { timeout: 7000 }, async t => {
  const tabs = numberedTabs();
  let change;
  const a = await setup(t, tabs, async candidate => change?.(candidate));
  const { registry, settings, confirmations } = a.extension;
  const b = await anotherClient(t, tabs, a.extension);
  success(await a.call(1));
  success(await b.call(4));
  Object.assign(settings, { pilotMode: "remember", pilotRememberedOrigins: [] });
  const original = registry.ownerOf(11);
  const third = { options: { clientName: "mock" }, tabClaimed() {}, tabReleased() {} };
  change = async candidate => {
    assert.equal(registry.ownerOf(11), original);
    await registry.release(11);
    registry.claim(candidate, third);
  };
  const failed = await b.force(1);
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /owner changed/);
  assert.equal(registry.ownerOf(11), third);
  assert.deepEqual(settings.pilotRememberedOrigins, []);
  change = undefined;
  await registry.release(11);
  registry.claim(tabs[0], original);
  success(await b.force(1));
  assert.equal(confirmations.length, 2);
  assert.deepEqual(settings.pilotRememberedOrigins, ["https://example.test"]);
  success(await b.force(4));
  assert.equal(confirmations.length, 2);
});

test("in-flight detach excludes competing force, normal claim and drag, without locking other pages", { timeout: 7000 }, async t => {
  const tabs = numberedTabs();
  const a = await setup(t, tabs);
  success(await a.call(1));
  const b = await anotherClient(t, tabs, a.extension);
  success(await b.call(4));
  const c = await anotherClient(t, tabs, a.extension);
  success(await c.call(5));
  const { registry } = a.extension;
  const [target] = tabs;
  const cSession = registry.ownerOf(15);
  let resume, notify;
  const gate = new Promise(resolve => { resume = resolve; });
  const entered = new Promise(resolve => { notify = resolve; });
  chrome.debugger.detach = async ({ tabId }) => {
    if (tabId === 11) { notify(); await gate; }
  };
  const pending = b.force(1);
  await entered;
  try {
    assert.equal(registry.isFree(11), false);
    assert.throws(() => registry.claim(target, cSession), /being transferred/);
    assert.match((await c.force(1)).content[0].text, /being transferred/);
    assert.match((await c.call(1)).content[0].text, /being transferred/);
    await registry.transfer(target, cSession);
    assert.equal(registry.ownerOf(11), undefined);
    assert.equal(success(await c.call(5)).status, "current");
  } finally { resume(); }
  success(await pending);
  assert.equal(registry.ownerOf(11), registry.ownerOf(14));
  assert.equal(registry.isMoving(11), false);
});

for (const failure of ["disconnect", "cancel", "attach", "group", "remember", "origin", "pending", "revoked"]) {
  test("failed forced takeover cleans up after " + failure, { timeout: 7000 }, async t => {
    const tabs = numberedTabs();
    const [target, other] = tabs;
    let beforeApproval;
    const a = await setup(t, tabs, async () => beforeApproval?.());
    success(await a.call(1));
    success(await a.call(2));
    const b = await anotherClient(t, tabs, a.extension);
    success(await b.call(4));
    const { registry, broker, settings } = a.extension;
    const original = registry.ownerOf(11);
    const dest = registry.ownerOf(14);
    const oldGroup = target.groupId;
    let cleanup;
    if (failure === "disconnect" || failure === "cancel") {
      chrome.debugger.detach = async ({ tabId }) => {
        if (tabId !== 11 || cleanup) return;
        cleanup = failure === "disconnect" ? broker.disconnect(dest.id) : dest.cancelTakeover();
      };
    } else if (failure === "attach") {
      const attach = chrome.debugger.attach;
      let once = true;
      chrome.debugger.attach = async ({tabId}) => {
        if (tabId === 11 && once) { once = false; throw new Error("attach failed"); }
        return attach({tabId});
      };
    } else if (failure === "group") {
      const group = chrome.tabs.group;
      let once = true;
      chrome.tabs.group = async opts => {
        if (once) { once = false; throw new Error("cannot group"); }
        return group(opts);
      };
    } else if (failure === "remember") {
      Object.assign(settings, { pilotMode: "remember", pilotRememberedOrigins: [] });
      chrome.storage.local.set = async () => { throw new Error("storage failure"); };
    } else if (failure === "origin") {
      beforeApproval = () => { target.url = "https://other.test/"; };
    } else if (failure === "pending") {
      beforeApproval = () => { target.pendingUrl = "https://example.test/loading"; };
    } else {
      beforeApproval = () => Object.assign(settings, { pilotMode: "remember", pilotRememberedOrigins: [] });
    }
    const response = await b.force(1);
    assert.equal(response.isError, true, JSON.stringify(response));
    await cleanup;
    assert.equal(registry.isMoving(11), false);
    assert.equal(registry.ownerOf(11), original);
    assert.equal(target.groupId, oldGroup);
    assert.equal(registry.ownerOf(other.id), original);
    assert.equal(registry.tabIdsOf(dest).includes(11), false);
    assert.equal(tabs.length, 5);
    if (failure !== "disconnect") {
      assert.equal(b.backend()._context.currentTab().page.url(), "https://example.test/page?id=14");
      assert.equal(success(await b.call(tabs.find(tab => tab.id === 14).index + 1)).status, "current");
    }
    if (!["origin", "pending", "revoked"].includes(failure))
      assert.equal(success(await a.call(target.index + 1)).url, target.url);
  });
}

test("pinned pages and personal groups keep their placement on forced takeover", { timeout: 7000 }, async t => {
  const tabs = numberedTabs();
  tabs[0].pinned = true;
  tabs[1].groupId = 70;
  const a = await setup(t, tabs);
  const { labels, broker, registry } = a.extension;
  const personal = { id: 70, title: "Personal", color: "red", windowId: 4 };
  labels.set(70, { ...personal });
  success(await a.call(1));
  success(await a.call(2));
  const from = registry.ownerOf(11);
  const b = await anotherClient(t, tabs, a.extension);
  success(await b.call(4));
  for (const n of [1, 2]) {
    const result = success(await b.force(n));
    assert.equal(result.groupColor, undefined);
    assert.equal(result.tabNumber, n);
    assert.equal(result.requestedTabNumber, n);
  }
  await broker.disconnect(from.id);
  assert.equal(tabs[0].pinned, true);
  assert.equal(tabs[1].groupId, 70);
  assert.deepEqual(labels.get(70), personal);
  assert.deepEqual(tabs.map(t => t.id), [11,12,13,14,15]);
});

test("aborted transfer and origin change after detach leave no orphan owner", async () => {
  for (const changed of [false, true]) {
    const tabs = numberedTabs();
    const { registry, groups } = mockExtension(tabs);
    await groups.ready;
    const client = () => ({ options: { clientName: "mock", tabGroup: {} }, tabClaimed() {}, tabReleased() {} });
    const a = client(), b = client();
    groups.register(a, true);
    groups.register(b, true);
    registry.claim(tabs[0], a);
    await registry.ownedTab(11).label;
    const start = { ...tabs[0] };
    await registry.takeNumbered(start, b, registry.snapshot(start), () => true, false);
    assert.equal(registry.isMoving(11), true);
    if (changed) tabs[0].url = "https://another.test/";
    const { outcome } = await registry.abortTransfer(b);
    assert.match(outcome, changed ? /Tab released/ : /ownership restored/);
    assert.equal(registry.ownerOf(11), changed ? undefined : a);
    assert.equal(registry.isMoving(11), false);
    assert.equal(b.handoff, undefined);
    assert.equal(registry.isFree(11), changed);
  }
});

test("source disconnect while waiting for the previous group cannot leave a stale owner", async () => {
  const tabs = numberedTabs();
  const { registry, groups } = mockExtension(tabs);
  await groups.ready;
  const client = () => ({ options: { clientName: "mock" }, tabClaimed() {}, tabReleased() {} });
  const a = client(), b = client();
  registry.claim(tabs[0], a);
  const moved = registry.takeNumbered(tabs[0], b, registry.snapshot(tabs[0]), () => true, false);
  a.disconnected = true;
  const cleanup = registry.releaseAll(a);
  await assert.rejects(moved, /changed/);
  await cleanup;
  assert.equal(registry.isFree(11), true);
  assert.equal(b.handoff, undefined);
});

test("uncommitted transfer expires after grouping and restores the original group", async () => {
  const tabs = numberedTabs();
  let expire;
  const { registry, groups } = mockExtension(tabs, undefined, (fn, ms) => {
    assert.equal(ms, 20000);
    expire = fn;
  });
  await groups.ready;
  const session = () => ({ options: { clientName: "mock", tabGroup: {} }, tabClaimed() {}, tabReleased() {} });
  const a = session(), b = session();
  groups.register(a, true);
  groups.register(b, true);
  const [target, keep, , dest] = tabs;
  for (const tab of [target, keep, dest]) {
    registry.claim(tab, tab === dest ? b : a);
    await registry.ownedTab(tab.id).label;
  }
  const start = { ...target };
  await registry.takeNumbered(start, b, registry.snapshot(start), () => true, false);
  await registry.ownedTab(target.id).attach("1.3");
  const tx = b.handoff;
  await registry.verifyTransfer(b, target.id, tx.id, 1);
  assert.equal(target.groupId, dest.groupId);
  expire();
  await tx.recovery;
  assert.equal(registry.ownerOf(target.id), a);
  assert.equal(target.groupId, keep.groupId);
  assert.equal(registry.isMoving(target.id), false);
  await assert.rejects(registry.commitTransfer(b, target.id, tx.id), /no longer active/);
});

test("normal copy source preserves the full URL and legacy selectors cannot force a takeover", async t => {
  const tabs = numberedTabs();
  tabs[0].url = "https://example.test/item?q=abc%20def&lang=zh#orders";
  const { call, tool, extension } = await setup(t, tabs);
  for (const args of [{action:"list", targetTabNumber:1}, {action:"list", appendTabNumber:1},
    {action:"list", targetUrl:tabs[0].url}]) {
    assert.equal((await tool("browser_tabs", {...args, force:true})).isError, true);
  }
  assert.deepEqual(extension.attached, []);
  assert.equal(success(await call(1)).url, tabs[0].url);
  assert.equal(success(await call(1)).url, tabs[0].url);
  assert.deepEqual(extension.attached, [11]);
  assert.equal(tabs.length, 5);
});
