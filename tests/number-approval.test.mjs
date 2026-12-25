import test from "node:test";
import "./web-locks.mjs";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { approvalFor } from "../extension/lib/number-approval.mjs";
import { siteAllowed, rememberSite, localSettings } from "../extension/lib/pilot-settings.mjs";
async function mayAutoApprove(tab, proof, request) {
  try { return await approvalFor(tab, proof, request) === "automatic"; }
  catch { return false; }
}

// Use the installed MCP signer, with a dummy token and no browser or MCP process.
const bundle = readFileSync(new URL("../node_modules/playwright-core/lib/coreBundle.js", import.meta.url), "utf8");
const signer = bundle.match(/function pilotTabProof\([\s\S]*?\n\}/)?.[0];
assert.ok(signer, "Run node setup.cjs to install the Pilot MCP patch.");
const sign = runInNewContext("(" + signer + ")", { require: createRequire(import.meta.url) });
const token = randomUUID();
const site = "https://example.test";
const tab = { id: 74, url: site + "/items?q=1#section" };
const relay = "ws://127.0.0.1:1234/extension/" + randomUUID();
const query = new URLSearchParams({ mcpRelayUrl: relay, client: '{"name":"test"}', targetTabNumber: "2" });
const connect = ["connect", query.toString()];
const append = ["append", relay, 3];
let settings;
test.beforeEach(() => {
  settings = { pilotMode: "remember", pilotRememberedOrigins: [site] };
  globalThis.chrome = { runtime: { sendNativeMessage: async () => ({ok: true, backup: null}) }, storage: { local: { get: async () => settings, set: async data => Object.assign(settings, data) } } };
  Object.defineProperty(globalThis, "localStorage", { configurable: true,
    value: { getItem: key => key === "auth-token" ? token : null } });
});

test("numbered connection and append accept the MCP proof without transmitting the token", async () => {
  for (const request of [connect, append]) {
    const proof = sign(token, request);
    assert.ok(!proof.includes(token));
    assert.equal(await mayAutoApprove(tab, proof, request), true);
  }
});

test("default auto mode authorizes only signed web targets and never learns new sites", async () => {
  settings = {};
  for (const request of [connect, append, ["open", relay, tab.url]]) {
    assert.equal(await approvalFor(tab, sign(token, request), request), "automatic");
    await assert.rejects(approvalFor(tab, null, request), /验证失败/);
    for (const url of ["file:///tmp/test", "edge://settings", "https://a:b@host.test/", "data:image/png,test"])
      await assert.rejects(approvalFor({ url }, sign(token, request), request));
  }
  await rememberSite(tab.url);
  assert.deepEqual(settings, {});
  settings = { pilotMode: "unknown", pilotRememberedOrigins: [] };
  assert.equal(await mayAutoApprove(tab, sign(token, connect), connect), false);
  chrome.storage.local.get = async () => { throw Error("offline"); };
  assert.equal(await mayAutoApprove(tab, sign(token, connect), connect), false);
});

test("remember mode needs confirmation before learning, ignores URL paths and separates sites", async () => {
  settings = { pilotMode: "remember", pilotRememberedOrigins: [] };
  assert.equal(await approvalFor(tab, sign(token, connect), connect), "remember");
  assert.deepEqual(settings.pilotRememberedOrigins, []);
  await Promise.all([rememberSite(tab.url), rememberSite("https://other.test/"), rememberSite(site)]);
  assert.deepEqual(settings.pilotRememberedOrigins, [site, "https://other.test"]);
  assert.equal(await approvalFor({ url: site + "/else" }, sign(token, append), append), "automatic");
  assert.equal(await siteAllowed("http://example.test"), false);
  assert.equal(await siteAllowed(site + ":123"), false);
});

test("disabled legacy sites are not carried into remembered sites", () => {
  assert.deepEqual(localSettings({ pilotAutoByNumber: false, pilotNumberOrigins: [site], pilotOrigins: [] }),
    { pilotMode: "auto", pilotRememberedOrigins: [] });
});

test("new tab proofs bind the URL, operation and relay", async () => {
  const request = ["open", relay, tab.url];
  const proof = sign(token, request);
  assert.equal(await approvalFor(tab, proof, request), "automatic");
  for (const other of [["open", relay, tab.url + "x"], ["open", relay + "x", tab.url], append])
    await assert.rejects(approvalFor(tab, proof, other), /验证失败/);
});

test("exact origin, no credentials and no pending navigation", async () => {
  const proof = sign(token, append);
  for (const url of ["http://example.test", site + ":8080", site + ".invalid",
    "https://sub.example.test", "https://user@example.test/", "edge://settings", "about:blank", "invalid"]) {
    assert.equal(await mayAutoApprove({ ...tab, url }, proof, append), false, url);
  }
  assert.equal(await mayAutoApprove({ ...tab, pendingUrl: site + "/next" }, proof, append), false);
});

test("missing, malformed, incorrect and stale proofs cannot approve either operation", async () => {
  for (const request of [connect, append]) {
    const time = Date.now() - 31000;
    const stale = time + "." + createHmac("sha256", token)
      .update(JSON.stringify(["edge-pilot-v1", time, ...request])).digest("base64");
    for (const proof of [sign("", request), "", "bad", {}, sign("different", request), stale])
      assert.equal(await mayAutoApprove(tab, proof, request), false);
  }
});

test("a proof cannot authorize another tab number, relay, client or operation", async () => {
  const firstProof = sign(token, connect);
  for (const field of ["targetTabNumber", "mcpRelayUrl", "client"]) {
    const modified = new URLSearchParams(query);
    modified.set(field, "7");
    assert.equal(await mayAutoApprove(tab, firstProof, ["connect", modified.toString()]), false);
  }
  assert.equal(await mayAutoApprove(tab, firstProof, append), false);
  const proof = sign(token, append);
  assert.equal(await mayAutoApprove(tab, proof, ["append", relay, 2]), false);
  assert.equal(await mayAutoApprove(tab, proof, ["append", relay + "x", 3]), false);
  assert.equal(await mayAutoApprove(tab, proof, connect), false);
});

test("the final origin check observes revoked permissions", async () => {
  assert.equal(await siteAllowed(tab.url), true);
  settings.pilotRememberedOrigins = [];
  assert.equal(await siteAllowed(tab.url), false);
});

test("forced takeover and normal proof are not interchangeable on either route", async () => {
  const forced = new URLSearchParams(query);
  forced.set("protocolVersion", "4");
  forced.set("force", "true");
  const plain = new URLSearchParams(forced);
  plain.delete("force");
  for (const [normal, takeover] of [[["connect", plain.toString()], ["connect", forced.toString()]],
    [append, [...append, true]]]) {
    assert.equal(await mayAutoApprove(tab, sign(token, takeover), takeover), true);
    assert.equal(await mayAutoApprove(tab, sign(token, normal), takeover), false);
    assert.equal(await mayAutoApprove(tab, sign(token, takeover), normal), false);
  }
});
