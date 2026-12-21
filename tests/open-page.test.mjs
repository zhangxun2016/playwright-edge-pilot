import test from "node:test";
import assert from "node:assert/strict";
import pilot from "../takeover.cjs";
import { createBackgroundTab, openCandidate } from "../extension/lib/open-page.mjs";

const url = "https://example.test/items?q=1#two";
const target = openCandidate(4, url);

function fixture() {
  const state = { active: true, windowId: 4, created: [], reserved: new Set() };
  const result = { windowId: 4, id: 9, active: false, url };
  globalThis.chrome = {
    windows: { getLastFocused: async () => ({ id: state.windowId }) },
    tabs: {
      create: async props => {
        state.created.push(props);
        assert.deepEqual(props, { windowId: 4, url, active: false });
        return { id: 9, windowId: 4, pendingUrl: url };
      },
      get: async id => {
        assert.equal(id, 9);
        assert.ok(state.reserved.has(id));
        return result;
      }
    }
  };
  const registry = {
    isFree: id => !state.reserved.has(id),
    reserve: async id => state.reserved.add(id),
    isReserved: id => state.reserved.has(id),
    unreserve: id => state.reserved.delete(id)
  };
  return { result, state, open: timeout => createBackgroundTab(target, registry, () => state.active, timeout) };
}

test("open accepts a single HTTP(S) URL with no embedded credentials or other selector", () => {
  assert.equal(pilot.openUrl({ url: "HTTPS://Example.test" }), "https://example.test/");
  assert.equal(pilot.openUrl({ url }), url);
  for (const value of [null, false, "", "foo", "file:///tmp/test", "about:blank", "edge://settings/",
    "https://*.test/", "https://user:password@a.test/", "javascript:void(0)", "https://a.test/\nb"]) {
    assert.throws(() => pilot.openUrl({ url: value }));
    assert.throws(() => openCandidate(4, value));
  }
  for (const extra of ["tabNumber", "windowId", "active", "targetUrl"])
    assert.throws(() => pilot.openUrl({ url, [extra]: 1 }));
  assert.throws(() => openCandidate(undefined, url));
});

test("a missing window or failed window preflight never launches Edge", () => {
  for (const result of [{ status: 1 }, { status: null }, { status: 0, stdout: "no" }])
    assert.throws(() => pilot.requireWindow(() => result), /Open an Edge window/);
  pilot.requireWindow(() => ({ status: 0, stdout: "yes\n" }));
});

test("cancel and window switch before creation leave existing tabs untouched", async () => {
  for (const changes of [{ active: false }, { windowId: 65 }]) {
    const { state, open } = fixture();
    Object.assign(state, changes);
    await assert.rejects(open(), /changed|expired/);
    assert.deepEqual(state.created, []);
  }
});

test("only the newly created ID is polled while its first navigation commits", async () => {
  const { state, open, result } = fixture();
  const get = chrome.tabs.get;
  let calls = 0;
  chrome.tabs.get = async id => {
    const tab = await get(id);
    return ++calls === 1 ? { ...tab, url: "about:blank", pendingUrl: url } : tab;
  };
  assert.deepEqual(await open(), result);
  assert.equal(calls, 2);
  assert.equal(state.created.length, 1);
  assert.equal(state.reserved.size, 0);
});

test("no fallback to another tab after a redirect, move, close, cancellation or timeout", async () => {
  for (const patch of [{ id: 10 }, { windowId: 5 }, { url: "https://elsewhere.test" }, { url: "edge://settings" },
    { pendingUrl: url }, "close", "cancel"]) {
    const { result, state, open } = fixture();
    if (patch === "cancel") chrome.tabs.get = async () => { state.active = false; return result; };
    else if (patch === "close") chrome.tabs.get = async () => undefined;
    else Object.assign(result, patch);
    await assert.rejects(open(0));
    assert.equal(state.created.length, 1);
    assert.equal(state.reserved.size, 0);
  }
});
