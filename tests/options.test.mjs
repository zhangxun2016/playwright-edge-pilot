import assert from "node:assert/strict";
import test from "node:test";
import "./web-locks.mjs";
import { readFileSync } from "node:fs";
import { backupOnUpdate, rememberSite, readSettings } from "../extension/lib/pilot-settings.mjs";
import { nativeFixture } from "./native-fixture.mjs";

const script = readFileSync(new URL("../extension/lib/ui/pilot-options.js", import.meta.url), "utf8")
  .replace("../pilot-settings.mjs", new URL("../extension/lib/pilot-settings.mjs", import.meta.url).href);
async function options(settings, sendNativeMessage) {
  const fields = {};
  for (const id of ["form", "#auto", "#remember", "#sites", "#clear", "#count", "#save", "#restore", "#backup", "#status"]) {
    fields[id] = { addEventListener(type, handler) { this[type] = handler; },
      replaceChildren(...items) { this.children = items; } };
  }
  globalThis.document = { querySelector: key => fields[key], createElement: () => ({}) };
  globalThis.chrome = { runtime: { sendNativeMessage }, storage: { local: {
    get: async () => structuredClone(settings),
    set: async values => Object.assign(settings, values)
  } } };
  await import("data:text/javascript," + encodeURIComponent(script) + "#" + crypto.randomUUID());
  return { fields, preview: fields["#restore"].click, save: () => fields.form.submit({ preventDefault() {} }) };
}

test("only two radio choices, default auto, remember mode persists and can be cleared", async t => {
  const { send, request } = nativeFixture(t);
  const settings = {};
  const html = readFileSync(new URL("../extension/pilot-options.html", import.meta.url), "utf8");
  assert.equal(html.match(/type="radio" name="mode"/g).length, 2);
  assert.doesNotMatch(html, /textarea|type="checkbox"/);
  const { fields, save } = await options(settings, send);
  assert.equal(fields["#auto"].checked, true);
  assert.equal(fields["#remember"].checked, false);
  fields["#remember"].checked = true;
  await save();
  assert.equal(settings.pilotMode, "remember");
  await rememberSite("https://a.test:8080/path");
  const learned = request({ action: "read" }).backup;
  assert.equal(learned.version, 2);
  assert.deepEqual(learned.settings.pilotRememberedOrigins, ["https://a.test:8080"]);
  await save();
  assert.match(fields["#status"].textContent, /刷新/);
  const reopened = await options(settings, send);
  assert.equal(reopened.fields["#remember"].checked, true);
  assert.equal(reopened.fields["#sites"].children[0].textContent, "https://a.test:8080");
  reopened.fields["#clear"].click();
  assert.equal(settings.pilotRememberedOrigins.length, 1);
  await reopened.save();
  assert.deepEqual(request({ action: "read" }).backup.settings.pilotRememberedOrigins, []);
});

test("legacy backup is readable, review before restoring, settings survive reinstallation", async t => {
  const { send, install, request } = nativeFixture(t);
  const original = { pilotNumberOrigins: ["https://a.test:8443"], pilotAutoByNumber: true,
    pilotOrigins: ["https://url-only.test"] };
  const old = { ...original };
  request({ action: "write", settings: original, expected: null });
  await options(old, send);
  await backupOnUpdate({ reason: "update" });
  assert.deepEqual(old, original);
  assert.deepEqual(request({ action: "read" }).backup.settings, original);
  install();
  const fresh = {};
  const { fields, preview, save } = await options(fresh, send);
  await backupOnUpdate({ reason: "install" });
  await backupOnUpdate({ reason: "update" });
  assert.deepEqual(request({ action: "read" }).backup.settings, original);
  assert.equal(fields["#restore"].hidden, false);
  assert.deepEqual(fresh, {});
  globalThis.confirm = () => false;
  await save();
  assert.deepEqual(fresh, {});
  preview();
  assert.equal(fields["#sites"].children.length, 2);
  assert.deepEqual(fresh, {});
  await save();
  assert.deepEqual(fresh, { pilotMode: "auto", pilotRememberedOrigins: ["https://url-only.test", "https://a.test:8443"] });
  assert.match(fields["#status"].textContent, /已恢复/);
  assert.deepEqual(request({ action: "read" }).backup.settings, fresh);
});

test("saving without a native host changes mode locally and reports backup failure", async () => {
  const local = {};
  const { fields, save } = await options(local, async () => { throw Error("missing host"); });
  fields["#remember"].checked = true;
  await save();
  assert.equal((await readSettings()).pilotMode, "remember");
  assert.equal(fields["#restore"].hidden, true);
  assert.match(fields["#status"].textContent, /本机备份未更新/);
});

test("unsaved changes and storage errors never reach the backup file", async () => {
  const calls = [];
  const { fields, save } = await options({}, async (_, message) => {
    calls.push(message.action);
    return { ok: true, backup: null };
  });
  fields["#remember"].checked = true;
  chrome.storage.local.set = async () => { throw Error("storage failure"); };
  await save();
  assert.deepEqual(calls, ["read"]);
  assert.match(fields["#status"].textContent, /storage failure/);
});
