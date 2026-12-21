// Edge native messaging, one request per process. No network or tab access.
import fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { backupHost, validateSettings } from "./extension/lib/pilot-settings.mjs";

const origin = "chrome-extension://fhdncmdehkeaofpchfpaecgmgbipajol/";
const support = join(homedir(), "Library/Application Support");
const directory = join(support, "Playwright Edge URL Pilot");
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

function install() {
  const hosts = join(support, "Microsoft Edge/NativeMessagingHosts");
  const lib = join(directory, "extension/lib");
  fs.mkdirSync(directory, { mode: 0o700, recursive: true });
  fs.mkdirSync(lib, { mode: 0o700, recursive: true });
  fs.mkdirSync(hosts, { mode: 0o700, recursive: true });
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const script = join(directory, "backup-host.mjs");
  const launcher = join(directory, "run-backup.sh");
  // Edge does not inherit the interactive shell's Node path. Keep the host
  // outside the unpacked extension so moving the repository cannot erase data.
  writeAtomic(join(lib, "pilot-settings.mjs"),
    fs.readFileSync(new URL("./extension/lib/pilot-settings.mjs", import.meta.url)));
  writeAtomic(script, fs.readFileSync(fileURLToPath(import.meta.url)));
  writeAtomic(launcher, "#!/bin/sh\nexec " + quote(process.execPath) + " " + quote(script) + ' "$@"\n', 0o700);
  writeAtomic(join(hosts, backupHost + ".json"), JSON.stringify({
    name: backupHost, type: "stdio", path: launcher, allowed_origins: [origin],
    description: "Playwright Edge URL Pilot authorization settings backup"
  }, null, 2) + "\n");
}

function load() {
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  if (!stat.isFile() || stat.size > maxBytes || stat.uid !== process.getuid() || (stat.mode & 0o077))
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

function readExactly(size) {
  const bytes = Buffer.alloc(size);
  for (let offset = 0; offset < size;) {
    const n = fs.readSync(0, bytes, offset, size - offset);
    if (!n) throw new Error("truncated message");
    offset += n;
  }
  return bytes;
}

function receive() {
  const size = readExactly(4).readUInt32LE();
  if (!size || size > maxBytes) throw new Error("invalid size");
  return JSON.parse(readExactly(size).toString("utf8"));
}

if (process.argv[2] === "--install") {
  install();
} else if (process.argv[2] === origin) {
  let response;
  try { response = handle(receive()); }
  catch {
    response = { ok: false, error: "备份读写失败，请检查 authorization.json 的格式和文件权限。原备份已保留。" };
  }
  const data = Buffer.from(JSON.stringify(response));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  process.stdout.write(Buffer.concat([header, data]));
} else {
  process.exitCode = 1;
}
