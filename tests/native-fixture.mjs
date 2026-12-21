import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { backupHost } from "../extension/lib/pilot-settings.mjs";

export function nativeFixture(t) {
  const home = mkdtempSync(join(tmpdir(), "Pilot 本机备份 'test'-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const support = join(home, "Library/Application Support");
  const file = join(support, "Playwright Edge URL Pilot/authorization.json");
  const env = { ...process.env, HOME: home };
  const install = () => {
    const script = fileURLToPath(new URL("../backup-host.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [script, "--install"], { env });
    assert.equal(result.status, 0, result.stderr.toString());
  };
  install();
  const manifest = JSON.parse(readFileSync(join(support, "Microsoft Edge/NativeMessagingHosts",
    backupHost + ".json"), "utf8"));
  assert.equal(manifest.name, backupHost);
  assert.deepEqual(manifest.allowed_origins, ["chrome-extension://fhdncmdehkeaofpchfpaecgmgbipajol/"]);
  const run = (input, origin = manifest.allowed_origins[0]) =>
    spawnSync(manifest.path, [origin], { input, env, timeout: 5000 });
  const send = (name, request) => {
    assert.equal(name, backupHost);
    const data = Buffer.from(JSON.stringify(request));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(data.length);
    const { stdout, status, stderr } = run(Buffer.concat([header, data]));
    assert.equal(status, 0, stderr.toString());
    assert.equal(stdout.readUInt32LE(), stdout.length - 4);
    return JSON.parse(stdout.subarray(4).toString());
  };
  return { install, file, run, send, request: data => send(backupHost, data) };
}
