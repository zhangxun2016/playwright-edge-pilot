// Edge native messaging, one request per process. No network or tab access.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { backupHost, validateSettings } from "./extension/lib/pilot-settings.mjs";

const origin = "chrome-extension://fhdncmdehkeaofpchfpaecgmgbipajol/";
const windows = process.platform === "win32";
const support = windows ? process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
  : join(homedir(), "Library/Application Support");
const appName = "Playwright Edge URL Pilot";
const directory = join(support, appName);
const file = join(directory, "authorization.json");
const maxBytes = 256 * 1024;

function writeAtomic(path, content, mode = 0o600, exclusive = false) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, content, { flag: "wx", mode, flush: true });
    if (exclusive) fs.linkSync(tmp, path);
    else fs.renameSync(tmp, path);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// Registration is injectable so the test suite never touches the real registry.
export function install(base = support, win = windows, run = execFileSync, node = process.execPath) {
  const dir = join(base, appName);
  const hosts = win ? dir : join(base, "Microsoft Edge/NativeMessagingHosts");
  const lib = join(dir, "extension/lib");
  fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  fs.mkdirSync(lib, { mode: 0o700, recursive: true });
  fs.mkdirSync(hosts, { mode: 0o700, recursive: true });
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const script = join(dir, "backup-host.mjs");
  const launcher = join(dir, win ? "run-backup.cmd" : "run-backup.sh");
  // Edge does not inherit the interactive shell's Node path. Keep the host
  // outside the unpacked extension so moving the repository cannot erase data.
  writeAtomic(join(lib, "pilot-settings.mjs"),
    fs.readFileSync(new URL("./extension/lib/pilot-settings.mjs", import.meta.url)));
  writeAtomic(script, fs.readFileSync(fileURLToPath(import.meta.url)));
  const command = win
    ? '@echo off\r\nsetlocal DisableDelayedExpansion\r\n@chcp 65001 >nul 2>nul\r\n"' +
      node.replaceAll("%", "%%") + '" "%~dp0backup-host.mjs" "%~1"\r\n'
    : "#!/bin/sh\nexec " + quote(node) + " " + quote(script) + ' "$@"\n';
  writeAtomic(launcher, command, 0o700);
  const manifest = join(hosts, backupHost + ".json");
  writeAtomic(manifest, JSON.stringify({
    name: backupHost, type: "stdio", path: launcher, allowed_origins: [origin],
    description: "Playwright Edge URL Pilot authorization settings backup"
  }, null, 2) + "\n");
  if (win) {
    const reg = win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe");
    const key = "HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\" + backupHost;
    run(reg, ["add", key, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"],
      { windowsHide: true, shell: false, timeout: 10000 });
  }
  return manifest;
}

function load() {
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  // Windows files inherit the user's LocalAppData ACL, not POSIX uid/mode.
  if (!stat.isFile() || stat.size > maxBytes ||
      (!windows && (stat.uid !== process.getuid() || (stat.mode & 0o077))))
    throw new Error("unsafe file");
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  if (![1, 2].includes(data?.version) || typeof data.savedAt !== "string" ||
      new Date(data.savedAt).toISOString() !== data.savedAt || Object.keys(data).length !== 3)
    throw new Error("invalid backup");
  const settings = validateSettings(data.settings);
  if (data.version !== (settings.pilotMode ? 2 : 1)) throw new Error("invalid backup format");
  return { version: data.version, savedAt: data.savedAt, settings };
}

function handle(message) {
  const current = load();
  if (message.action === "read" || (message.action === "seed" && current))
    return { ok: true, backup: current };
  if (message.action !== "write" && message.action !== "seed") throw new Error("invalid action");
  if (message.action === "write" && message.expected !== (current?.savedAt ?? null))
    return { ok: false, error: "备份已变化，请重新打开授权设置并核对。" };
  const settings = validateSettings(message.settings);
  const backup = { version: settings.pilotMode ? 2 : 1, savedAt: new Date().toISOString(), settings };
  const json = JSON.stringify(backup, null, 2) + "\n";
  if (Buffer.byteLength(json) > maxBytes) throw new Error("too large");
  writeAtomic(file, json, 0o600, !current);
  return { ok: true, backup };
}

// Use the binary stream on both platforms, including Windows named pipes.
// Edge waits for our reply before closing stdin, so do not wait for EOF.
async function receive() {
  const bytes = Buffer.alloc(maxBytes + 4);
  let offset = 0;
  for await (const chunk of process.stdin) {
    offset += chunk.copy(bytes, offset);
    if (offset < 4) continue;
    const size = bytes.readUInt32LE();
    if (!size || size > maxBytes) throw new Error("invalid size");
    if (offset >= size + 4) return JSON.parse(bytes.toString("utf8", 4, size + 4));
  }
  throw new Error("truncated message");
}

async function main() {
  if (process.argv[2] === "--install") return install();
  if (process.argv[2] !== origin) { process.exitCode = 1; return; }
  let response;
  try { response = handle(await receive()); }
  catch {
    response = { ok: false, error: "备份读写失败，请检查 authorization.json 的格式和文件权限。原备份已保留。" };
  }
  const data = Buffer.from(JSON.stringify(response));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  process.stdout.write(Buffer.concat([header, data]));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
