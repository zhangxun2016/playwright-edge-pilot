import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import pilot from "../takeover.cjs";

const url = "https://example.test/shared";
const receipt = id => ({ tabId: id, tabNumber: [77, 15, 51].indexOf(id) + 1, windowId: 3, title: "Same title", url });

function fixture() {
  const events = new EventEmitter();
  const tabs = [];
  const sessions = new Map();
  let current;
  const calls = [];
  const model = {
    _tabSessions: sessions, pilotInitialTab: receipt(77),
    async request(method, [id]) {
      assert.equal(method, "pilot.verifyTab");
      calls.push(["verify", id]);
      return receipt(id);
    }
  };
  function attach(id) {
    const targetId = "target-" + id;
    sessions.set(id, { targetInfo: { targetId } });
    const page = { isClosed: () => false, url: () => url,
      _connection: { toImpl: () => ({ delegate: { _targetId: targetId } }) } };
    const tab = { id, page };
    tabs.push(tab);
    current ??= tab;
    events.emit("page", page);
    return tab;
  }
  const context = {
    tabs: () => tabs, currentTab: () => current,
    ensureBrowserContext: async () => events, redactSecrets: s => s,
    _setCurrentTab: tab => { current = tab; calls.push(["select", tab.id]); }
  };
  const connection = { model, async appendTab(number) {
    const id = [77, 15, 51][number - 1];
    calls.push(["request", number]);
    if (sessions.has(id)) return { ...receipt(id), alreadyShared: true };
    setImmediate(() => attach(id));
    return receipt(id);
  } };
  const run = async (number, first = false, signal) => {
    const response = await pilot.takeoverTab({ _context: context }, connection, number, first, performance.now(), signal);
    const result = JSON.parse(response.content[0].text);
    assert.equal(result.tabNumber, number);
    assert.equal(result.url, url);
    assert.equal(result.title, "Same title");
    assert.ok(result.timingMs.total >= 0);
    return result.status;
  };
  attach(77);
  return { events, attach, context, model, run, calls, connection };
}

test("reject missing, noninteger, conflicting or out-of-range input before connecting", () => {
  for (const n of [null, "3", 0, -2, 0.5, 2 ** 53, undefined])
    assert.throws(() => pilot.tabNumber({ tabNumber: n }), /positive/);
  for (const extra of ["index", "targetUrl", "appendTabNumber", "targetTabNumber", "action"])
    assert.throws(() => pilot.tabNumber({ tabNumber: 2, [extra]: 1 }), /only/);
  assert.equal(pilot.tabNumber({ tabNumber: 3 }), 3);
});

test("one call per connect, append, reselect and reuse despite identical URLs and titles", async () => {
  const { run, context, calls, events, attach } = fixture();
  assert.equal(await run(1, true), "connected");
  const pending = run(3);
  await Promise.resolve();
  attach(15); // Out-of-order arrival, also the same URL.
  assert.equal(await pending, "added");
  assert.equal(context.currentTab().id, 51);
  assert.equal(await run(1), "selected");
  assert.equal(await run(1), "current");
  assert.deepEqual(calls, [["verify",77], ["request",3], ["verify",51], ["select",51],
    ["request",1], ["verify",77], ["select",77], ["request",1], ["verify",77]]);
  assert.equal(events.listenerCount("page"), 0);
});

test("numbered takeover follows same-origin route changes on the approved target only", async () => {
  const { model, context, connection, attach } = fixture();
  const shared = attach(15);
  shared.page.url = () => url + "#before";
  model.request = async () => ({ ...receipt(15), url: url + "/moved?after=1" });
  const result = await pilot.takeoverTab({ _context: context }, connection, 2, false, performance.now());
  assert.equal(JSON.parse(result.content[0].text).url, url + "/moved?after=1");
  assert.equal(context.currentTab(), shared);
  shared.page.url = () => "https://different.test/";
  await assert.rejects(pilot.takeoverTab({ _context: context }, connection, 2, false, performance.now()), /changed/);
});

test("opening a new URL still checks the exact committed URL at selection", async () => {
  const { model, context, connection, attach } = fixture();
  attach(15);
  connection.openTab = async () => ({ ...receipt(15), openUrl: url });
  model.request = async () => ({ ...receipt(15), url: url + "/moved" });
  await assert.rejects(pilot.takeoverTab({ _context: context }, connection, undefined, false, performance.now(), undefined, url), /changed/);
  assert.equal(context.currentTab().id, 77);
});

test("selection fails closed when approval is denied, stale, ambiguous or withdrawn", async () => {
  for (const change of [{ tabId: 99 }, { windowId: 2 }, { url: "https://different.test/" },
      { url: "http://example.test/shared" }, { url: "https://example.test:8080/shared" },
      { url: "https://user@example.test/" }, { url: "edge://settings/" }]) {
    const { model, run, context } = fixture();
    model.request = async () => ({ ...receipt(15), ...change });
    await assert.rejects(run(2), /changed/);
    assert.equal(context.currentTab().id, 77);
  }
  const { run, context, connection, model, attach } = fixture();
  connection.appendTab = async () => { throw Error("denied"); };
  await assert.rejects(run(2), /denied/);
  model.pilotInitialTab = undefined;
  await assert.rejects(run(1, true), /Reload/);
  connection.appendTab = async () => ({ title: "Same title", url });
  await assert.rejects(run(2), /Reload/);
  connection.appendTab = async () => receipt(15);
  model.request = async () => { model._tabSessions.delete(15); return receipt(15); };
  attach(15);
  await assert.rejects(run(2), /changed/);
  assert.equal(context.currentTab().id, 77);
});

test("timeout, cancellation and disconnect remove listeners and never select a late tab", async () => {
  for (const mode of ["timeout", "abort", "close"]) {
    const { context, model, events, attach } = fixture();
    const controller = new AbortController();
    const p = pilot.waitForTab(context, events, model, 15, controller.signal, 10);
    if (mode === "abort") controller.abort();
    if (mode === "close") events.emit("close");
    await assert.rejects(p, /cancelled|closed|Timed out/);
    assert.deepEqual(events.eventNames(), []);
    attach(15);
    assert.equal(context.currentTab().id, 77);
  }
});

test("force accepts booleans only and an older extension never receives a fallback append", async () => {
  assert.equal(pilot.schema.inputSchema.properties.force.default, false);
  for (const force of ["true", "false", null, 0, 1, [], {}, undefined])
    assert.throws(() => pilot.tabNumber({ tabNumber: 3, force }), /boolean/);
  for (const force of [false, true]) assert.equal(pilot.tabNumber({ tabNumber: 3, force }), 3);
  assert.throws(() => pilot.openUrl({ url, force: true }));
  const { context, connection, calls } = fixture();
  await assert.rejects(pilot.takeoverTab({ _context: context }, connection, 2, false,
    performance.now(), undefined, undefined, true), /0\.8\.0/);
  assert.deepEqual(calls, []);
});
