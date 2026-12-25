import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { nativeFixture } from "./native-fixture.mjs";

const settings = { pilotAutoByNumber: true, pilotNumberOrigins: ["https://one.test:8181"],
  pilotOrigins: ["https://two.test"] };
const write = { action: "write", expected: null, settings };

test("native install is idempotent and backup stays private, validated and intact", t => {
  const { file, request, install } = nativeFixture(t);
  assert.deepEqual(request({ action: "read" }), { ok: true, backup: null });
  assert.equal(existsSync(file), false);
  const { backup } = request(write);
  assert.deepEqual(backup.settings, settings);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  install();
  assert.deepEqual(request({ action: "read" }).backup, backup);
  const other = { ...settings, pilotAutoByNumber: false };
  assert.deepEqual(request({ action: "seed", settings: other }).backup, backup);
  assert.equal(request({ ...write, settings: other }).ok, false);
  assert.deepEqual(request({ action: "read" }).backup, backup);
  const revoked = { pilotAutoByNumber: false, pilotNumberOrigins: [], pilotOrigins: [] };
  assert.equal(request({ ...write, expected: backup.savedAt, settings: revoked }).ok, true);
  assert.deepEqual(request({ action: "read" }).backup.settings, revoked);
});

test("no write on invalid origins, tokens, unknown operations or malformed native messages", t => {
  const { file, request, run } = nativeFixture(t);
  for (const patch of [{ token: "secret" }, { pilotAutoByNumber: 1 }, { pilotOrigins: "https://x.test" },
    { pilotNumberOrigins: [] }, ...["*", "https://x.test/path", "https://%2a.test",
    "https://a:b@x.test", "https://x.test?q", "file:///etc"].map(site => ({ pilotOrigins: [site] }))]) {
    assert.equal(request({ ...write, settings: { ...settings, ...patch } }).ok, false);
  }
  assert.equal(request({ ...write, action: "other" }).ok, false);
  assert.equal(run(Buffer.alloc(4), "chrome-extension://unrelated/").status, 1);
  for (const bytes of [Buffer.from([255, 255, 255, 255]), Buffer.from([10, 0, 0, 0, 1])]) {
    const { stdout } = run(bytes);
    assert.equal(JSON.parse(stdout.subarray(4)).ok, false);
  }
  assert.equal(existsSync(file), false);
});

test("corrupt or unrecognized backup is never applied or overwritten", t => {
  const { file, request } = nativeFixture(t);
  for (const raw of ["truncated", JSON.stringify({ version: 2, savedAt: new Date().toISOString(), settings }),
    JSON.stringify({ version: 1, savedAt: new Date().toISOString(), settings: { ...settings, pilotOrigins: ["*"] } })]) {
    writeFileSync(file, raw, { mode: 0o600 });
    assert.equal(request({ action: "read" }).ok, false);
    assert.equal(request(write).ok, false);
    assert.equal(readFileSync(file, "utf8"), raw);
  }
});
