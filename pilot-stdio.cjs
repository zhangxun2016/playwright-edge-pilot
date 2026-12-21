"use strict";

// Keep the assistant's stdio connection across Pilot upgrades. Each assistant
// owns its own worker. Never scan processes, replay tool calls or close Edge.
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { readFileSync, statSync } = require("node:fs");
const { join } = require("node:path");
const { createInterface } = require("node:readline");

const cli = join(__dirname, "node_modules/@playwright/mcp/cli.js");
const bundle = join(__dirname, "node_modules/playwright-core/lib/coreBundle.js");
const files = [cli, bundle, join(__dirname, "takeover.cjs"), join(__dirname, "pilot-transport.cjs")];

function revision(previous) {
  const stamp = files.map(file => {
    const { ino, size, mtimeMs } = statSync(file);
    return [ino, size, mtimeMs].join(":");
  }).join("/");
  if (previous?.stamp === stamp) return previous;
  const hash = createHash("sha256");
  for (const file of files) {
    const data = readFileSync(file);
    if (file === bundle && (!data.includes("pilot-transport.cjs") || !data.includes("browser_takeover_tab") || !data.includes("target.force")))
      throw new Error("Pilot installation is incomplete.");
    hash.update(data);
  }
  return { stamp, digest: hash.digest("hex") };
}

const output = line => process.stdout.write(line + "\n");
function fail(id, message) {
  if (id !== undefined)
    output(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } }));
}

let active, initialize, initialized, switching, stopping, protocolVersion;
const workers = new Set();
const pending = new Set();

function start(version) {
  const child = spawn(process.execPath, [cli, ...process.argv.slice(2)], {
    stdio: ["pipe", "pipe", "inherit"], windowsHide: true
  });
  const worker = { child, version };
  workers.add(worker);
  worker.closed = new Promise(resolve => child.once("close", () => {
    workers.delete(worker);
    worker.handshake?.reject(new Error("Pilot stopped during startup."));
    if (worker === active) {
      active = undefined;
      for (const id of pending) fail(id, "Pilot stopped. The operation was not replayed.");
      pending.clear();
    }
    resolve();
  }));
  child.on("error", () => worker.handshake?.reject(new Error("Pilot failed to start.")));
  child.stdin.on("error", () => {}); // A closed worker is handled above.
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (worker.handshake && msg.id === worker.handshake.id && !msg.method) {
      if (protocolVersion && msg.result?.protocolVersion === protocolVersion) worker.handshake.resolve();
      else worker.handshake.reject(new Error("Pilot initialization failed."));
      return;
    }
    if (worker !== active) return;
    if (!msg.method && msg.id !== undefined) {
      if (msg.id === initialize?.id && !protocolVersion) protocolVersion = msg.result?.protocolVersion;
      pending.delete(msg.id);
    }
    output(line);
  });
  return worker;
}

async function retire(worker) {
  if (!worker || !workers.has(worker)) return;
  worker.child.kill("SIGTERM");
  const timer = setTimeout(() => worker.child.kill("SIGKILL"), 2000);
  try { await worker.closed; } finally { clearTimeout(timer); }
}

async function replace(version) {
  // Check the replacement before retiring a working session. Only the MCP
  // handshake is repeated. The new worker has no browser connection yet.
  const next = start(version);
  let timer;
  try {
    await new Promise((resolve, reject) => {
      next.handshake = { id: initialize.id, resolve, reject };
      timer = setTimeout(() => reject(new Error("Pilot startup timeout.")), 8000);
      next.child.stdin.write(initialize.line + "\n");
    });
    next.handshake = undefined;
    next.child.stdin.write(initialized + "\n");
    if (stopping || switching.cancelled) return;
    if (!workers.has(next) || revision(version).digest !== version.digest)
      throw new Error("Pilot changed during startup.");
    await retire(active);
    if (stopping) return;
    if (!workers.has(next)) throw new Error("Pilot stopped during replacement.");
    active = next;
  } finally {
    clearTimeout(timer);
    if (active !== next) await retire(next);
  }
}

async function receive(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (stopping) return;
  if (msg.method === "initialize" && !initialize) initialize = { id: msg.id, line };
  if (msg.method === "notifications/initialized" && !initialized) initialized = line;
  if (switching) {
    if (msg.method === "notifications/cancelled" && msg.params?.requestId === switching.id)
      switching.cancelled = true;
    if (msg.method === "ping") output(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
    else if (msg.method) fail(msg.id, "Pilot is reconnecting. Wait for the current takeover.");
    return;
  }
  const args = msg.params?.arguments;
  const takeover = msg.method === "tools/call" && msg.params?.name === "browser_takeover_tab" &&
    Number.isSafeInteger(args?.tabNumber) && args.tabNumber > 0 &&
    (!Object.hasOwn(args, "force") || typeof args.force === "boolean") &&
    Object.keys(args).every(k => k === "tabNumber" || k === "force" || k === "_meta");
  if (takeover && initialize && initialized) {
    const version = revision(active?.version);
    if (args.force && active && active.version.digest !== version.digest)
      return fail(msg.id, "Pilot changed. Restart this Pilot MCP service before forced takeover. Existing tabs were left connected.");
    if (!active || active.version.digest !== version.digest) {
      if (pending.size) return fail(msg.id, "Another Edge Pilot operation is in progress.");
      switching = { id: msg.id, cancelled: false };
      try {
        await replace(version);
        if (stopping || switching.cancelled) return;
      } finally {
        switching = undefined;
      }
    } else active.version = version;
  }
  if (!active) return fail(msg.id, "Pilot is disconnected. Take over an Edge tab by number.");
  if (msg.method && msg.id !== undefined) pending.add(msg.id);
  active.child.stdin.write(line + "\n");
}

async function stop() {
  if (stopping) return;
  stopping = true;
  await Promise.all([...workers].map(retire));
  process.exit(0);
}

active = start(revision());
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", line => receive(line).catch(() => {
  fail(JSON.parse(line).id, "Could not refresh Edge Pilot. Check the local installation and try again.");
}));
input.on("close", stop);
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.stdout.on("error", stop);
