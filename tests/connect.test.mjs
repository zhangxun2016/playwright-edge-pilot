// Exercise the real confirmation-page effect and Allow action with in-memory
// React hooks. No browser, persistent credentials or network involved.
import assert from "node:assert/strict";
import test from "node:test";
import { compileFunction } from "node:vm";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { approvalFor } from "../extension/lib/number-approval.mjs";

const source = readFileSync(new URL("../extension/lib/ui/connect.js", import.meta.url), "utf8");
const build = compileFunction(source.slice(source.indexOf("var SUPPORTED_PROTOCOL_VERSION"), source.indexOf("var container =")) +
  "\nreturn ConnectApp;", ["window", "location", "chrome", "approvalFor", "import_react", "import_jsx_runtime",
    "PageHeader", "TabItem", "Button", "alert"]);
const token = crypto.randomUUID();
const url = "https://example.test/path?q=one&lang=zh#footer";
const relay = "ws://127.0.0.1:1234/extension/" + crypto.randomUUID();
const sign = (...args) => {
  const at = Date.now();
  return at + "." + createHmac("sha256", token).update(JSON.stringify(["edge-pilot-v1", at, ...args])).digest("base64");
};

async function run({ selector, mode = "auto", sites = [], append = false, invalid = false, force = false, unsigned = false }) {
  const messages = [];
  const candidate = { id: selector === "openUrl" ? -1 : 33, windowId: 8, url };
  const query = new URLSearchParams({ mcpRelayUrl: relay, client: '{"name":"test"}', background: "true",
    protocolVersion: force ? "4" : selector ? "3" : "2" });
  if (selector) {
    query.set(selector, selector === "targetTabNumber" ? "3" : url);
    if (force && !unsigned) query.set("force", "true");
    query.set("pilotProof", invalid ? "invalid" : sign("connect", query.toString()));
  }
  if (force && unsigned) query.set("force", "true");
  const location = { pathname: "/connect.html", search: append ? "?appendRequest=unique" : "?" + query };
  const window = { location, history: { replaceState(_, __, path) { assert.ok(!path.includes("pilotProof")); } } };
  const state = [];
  let next, effect, click;
  const hooks = {
    useState(value) {
      const key = next++;
      if (!(key in state)) state[key] = value;
      return [state[key], fresh => { state[key] = fresh; }];
    },
    useCallback(fn) { return fn; },
    useEffect(fn) { effect = fn; }
  };
  const jsx = (type, props) => { if (type === "Button") click = props.onClick; };
  const chrome = globalThis.chrome = {
    storage: { local: { get: async () => ({ pilotMode: mode, pilotRememberedOrigins: sites }) } },
    runtime: { async sendMessage(message) {
      messages.push(message);
      if (message.type === "connectionRequested") return { success: true, candidate };
      if (message.type === "getCandidates") return { tabs: [candidate], groups: [] };
      if (message.type === "getAppendApproval" && force)
        return { success: true, tab: candidate, number: 3, force: true, relayUrl: relay,
          proof: unsigned ? sign("append", relay, 3) : sign("append", relay, 3, true) };
      if (message.type === "getAppendApproval")
        return { success: true, tab: candidate, openUrl: url, relayUrl: relay, proof: sign("open", relay, url) };
      return { success: true };
    } }
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => token } });
  const app = build(window, location, chrome, approvalFor, hooks, { jsx, jsxs: jsx },
    "PageHeader", "TabItem", "Button", () => {});
  next = 0;
  app();
  const cleanup = effect();
  try {
    for (let i = 0; i < 100 && !state[1] && state[0]?.type !== "error" && state[0]?.type !== "connected"; i++)
      await new Promise(resolve => setTimeout(resolve, 2));
    next = 0;
    app();
    return { messages, status: state[0], choice: state[3], click };
  } finally { cleanup(); }
}

test("signed number, exact URL and new URL automatically confirm a single specific target", async () => {
  for (const selector of ["targetTabNumber", "targetUrl", "openUrl"]) {
    const { status, messages, click } = await run({ selector });
    assert.equal(status.type, "connected");
    assert.equal(click, undefined);
    assert.equal(messages.length, 2);
    const choice = messages.at(-1).selection;
    assert.equal(choice.automatic, true);
    assert.equal(choice[selector], selector === "targetTabNumber" ? 3 : url);
    assert.equal(choice.expectedWindowId, 8);
    assert.deepEqual(choice.tabIds, [selector === "openUrl" ? -1 : 33]);
  }
});

test("remember mode preselects the intended page but waits for Allow on first use", async () => {
  for (const append of [false, true]) {
    const { choice, click, messages } = await run({ selector: "openUrl", mode: "remember", append });
    assert.deepEqual(choice.tabIds, [-1]);
    assert.equal(messages.length, 1);
    click();
    assert.equal(messages.length, 2);
    assert.equal(messages[1].type, append ? "allowAppend" : "connect");
    assert.equal((messages[1].selection ?? messages[1]).remember, true);
    const restored = await run({ selector: "openUrl", mode: "remember", sites: ["https://example.test"], append });
    assert.equal(restored.status.type, "connected");
    assert.equal(restored.click, undefined);
  }
});

test("invalid proof fails, an untargeted v2 connection remains a manual picker", async () => {
  const failed = await run({ selector: "openUrl", invalid: true });
  assert.equal(failed.status.type, "error");
  assert.equal(failed.click, undefined);
  assert.equal(failed.messages.some(m => m.type === "connect"), false);
  const manual = await run({});
  assert.equal(manual.messages.at(-1).type, "getCandidates");
  assert.deepEqual(manual.choice, {});
  manual.click();
  assert.equal(manual.messages.at(-1).type, "getCandidates");
});

test("forced initial and append requests use existing automatic and remember approval only", async () => {
  for (const append of [false, true]) {
    const options = { selector: "targetTabNumber", force: true, append };
    const automatic = await run(options);
    assert.equal(automatic.status.type, "connected");
    assert.equal(automatic.click, undefined);
    const approved = automatic.messages.at(-1);
    assert.equal((approved.selection ?? approved).force, true);
    assert.equal((approved.selection ?? approved).automatic, true);
    const manual = await run({ ...options, mode: "remember" });
    assert.equal(manual.messages.length, 1);
    assert.deepEqual(manual.choice.tabIds, [33]);
    manual.click();
    const allow = manual.messages.at(-1);
    assert.equal((allow.selection ?? allow).force, true);
    assert.equal((allow.selection ?? allow).remember, true);
    const invalid = await run({ ...options, unsigned: true });
    assert.equal(invalid.status.type, "error");
    assert.equal(invalid.click, undefined);
    assert.equal(invalid.messages.length, 1);
  }
  for (const selector of ["targetUrl", "openUrl", undefined]) {
    const invalid = await run({ selector, force: true });
    assert.equal(invalid.status.type, "error");
    assert.equal(invalid.messages.length, 0);
  }
});
