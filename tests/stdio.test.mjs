import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

test("the portable Node entry registers both Pilot tools via the real MCP worker", { timeout: 20000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), "Pilot 用户 测试-"));
  const entry = fileURLToPath(new URL("../launch.cjs", import.meta.url));
  const env = { ...process.env, HOME: home, USERPROFILE: home, PLAYWRIGHT_MCP_EXTENSION_TOKEN: "test-only" };
  const proc = spawn(process.execPath, [entry], { cwd: home, env, windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
  const closed = once(proc, "close");
  t.after(async () => {
    proc.stdin.end();
    const timer = setTimeout(() => proc.kill(), 5000);
    try { await closed; } finally {
      clearTimeout(timer);
      rmSync(home, { recursive: true, force: true });
    }
  });
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const send = (method, params, id) => proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }, 1);
  assert.equal(JSON.parse((await lines.next()).value).result.protocolVersion, "2025-06-18");
  send("notifications/initialized", {});
  send("tools/list", {}, 2);
  const list = JSON.parse((await lines.next()).value).result.tools;
  assert.ok(list.some(tool => tool.name === "browser_open_tab"));
  assert.equal(list.find(tool => tool.name === "browser_takeover_tab").inputSchema.properties.force.type, "boolean");
});

// Stub only the worker behind the real launcher. No Edge, user token or user profile.
const workerSource = [
  'const { createInterface } = require("node:readline");',
  'const fs = require("node:fs");',
  'let initialized = false, calls = 0;',
  'createInterface({ input: process.stdin }).on("line", line => {',
  '  const {id,method,params} = JSON.parse(line);',
  '  const reply = result => console.log(JSON.stringify({jsonrpc:"2.0",id,result}));',
  '  if (method === "initialize") return reply({protocolVersion:params.protocolVersion});',
  '  if (method === "notifications/initialized") { initialized = true; return; }',
  '  if (!initialized) process.exit(42);',
  '  const name = params?.name;',
  '  if (name === "exit") { reply("stopping"); process.exit(0); }',
  '  if (name === "abort") process.exit(1);',
  '  if (name === "browser_takeover_tab" || name === "browser_open_tab") {',
  '    fs.appendFileSync("calls.log", name + "\\n");',
  '    calls++;',
  '  }',
  '  reply({pid:process.pid, calls, args:params?.arguments, isError:params?.arguments?.tabNumber===9});',
  '});'
].join("\n");

function installation(t) {
  const dir = mkdtempSync(join(tmpdir(), "pilot-stdio-"));
  const clients = [];
  t.after(async () => {
    // Windows locks a process's working directory until that process exits.
    await Promise.all(clients.map(close => close()));
    rmSync(dir, { recursive: true, force: true });
  });
  const cli = join(dir, "node_modules/@playwright/mcp/cli.js");
  const bundle = join(dir, "node_modules/playwright-core/lib/coreBundle.js");
  for (const file of [cli, bundle]) mkdirSync(join(file, ".."), { recursive: true });
  for (const file of ["launch.sh", "launch.cjs", "pilot-stdio.cjs", "takeover.cjs", "pilot-transport.cjs"])
    copyFileSync(new URL("../" + file, import.meta.url), join(dir, file));
  writeFileSync(cli, workerSource);
  const upgrade = tag => writeFileSync(bundle, "// pilotLauncher.runningEdge pilot-transport.cjs browser_takeover_tab target.force " + tag);
  upgrade("first");
  return { dir, bundle, upgrade, connect: () => client(dir, clients), calls: () => readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n") };
}

async function client(dir, clients) {
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, PLAYWRIGHT_EDGE_PILOT_NODE: process.execPath };
  delete env.PLAYWRIGHT_MCP_EXTENSION_TOKEN;
  const windows = process.platform === "win32";
  const proc = spawn(windows ? process.execPath : "/bin/sh", [windows ? "launch.cjs" : "launch.sh"], {
    cwd: dir, env, windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"]
  });
  const closed = once(proc, "close");
  clients.push(async () => { proc.stdin.end(); await closed; });
  let nextId = 1;
  const pending = new Map();
  createInterface({ input: proc.stdout }).on("line", line => {
    const reply = JSON.parse(line);
    assert.ok(pending.has(reply.id), "a handshake or duplicate response leaked");
    pending.get(reply.id)(reply.error ?? reply.result);
    pending.delete(reply.id);
  });
  const send = (method, params, id) => proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n");
  const request = (method, params) => new Promise(resolve => {
    const id = nextId++;
    pending.set(id, resolve);
    send(method, params, id);
  });
  assert.equal((await request("initialize", { protocolVersion: "2025-06-18" })).protocolVersion, "2025-06-18");
  send("notifications/initialized", {});
  const call = (name, args) => request("tools/call", { name, arguments: args });
  return { call, take: tabNumber => call("browser_takeover_tab", { tabNumber }), status: () => request("tools/list", {}) };
}

test("a new Pilot build replaces only this client's worker before a single takeover", { timeout: 6000 }, async t => {
  const { connect, calls, upgrade } = installation(t);
  const first = await connect();
  const second = await connect();
  const old = await first.take(1);
  const other = await second.status();
  assert.equal((await first.take(2)).pid, old.pid);
  upgrade("second");
  const current = await first.take(3);
  assert.notEqual(current.pid, old.pid);
  assert.deepEqual(current.args, { tabNumber: 3 });
  assert.equal(current.calls, 1);
  assert.equal((await second.status()).pid, other.pid);
  assert.equal((await first.take(3)).pid, current.pid);
  assert.deepEqual(calls(), Array(4).fill("browser_takeover_tab"));
});

test("a stopped MCP worker recovers on the next numbered takeover, without replay", { timeout: 6000 }, async t => {
  const { connect, calls } = installation(t);
  const { call, take } = await connect();
  const first = await take(1);
  assert.match((await call("abort", {})).message, /not replayed/);
  assert.match((await call("browser_open_tab", { url: "https://example.test" })).message, /disconnected/);
  assert.notEqual((await take(1)).pid, first.pid);
  assert.equal(calls().length, 2);
});

test("incomplete updates, rejected takeovers and opens never trigger a duplicate call", { timeout: 6000 }, async t => {
  const { connect, bundle, calls, upgrade } = installation(t);
  const { call, take, status } = await connect();
  const before = await status();
  assert.equal((await take(9)).isError, true);
  assert.equal((await status()).pid, before.pid);
  writeFileSync(bundle, "pilot-transport.cjs browser_takeover_tab");
  assert.match((await take(1)).message, /local installation/);
  assert.equal((await status()).pid, before.pid);
  upgrade("next");
  assert.equal((await call("browser_open_tab", { url: "https://example.test" })).pid, before.pid);
  assert.deepEqual(calls(), ["browser_takeover_tab", "browser_open_tab"]);
});

test("a broken replacement keeps the connected worker and never receives a takeover", { timeout: 6000 }, async t => {
  const { dir, connect, upgrade, calls } = installation(t);
  const { take, status } = await connect();
  const original = await take(1);
  const cli = join(dir, "node_modules/@playwright/mcp/cli.js");
  upgrade("new");
  writeFileSync(cli, "process.exit(2);");
  assert.match((await take(2)).message, /local installation/);
  assert.equal((await status()).pid, original.pid);
  assert.deepEqual(calls(), ["browser_takeover_tab"]);
  writeFileSync(cli, workerSource);
  assert.notEqual((await take(2)).pid, original.pid);
  assert.deepEqual(calls(), ["browser_takeover_tab", "browser_takeover_tab"]);
});

test("force never retires a live stale worker and recovers a stopped one once", { timeout: 6000 }, async t => {
  const { connect, upgrade, calls } = installation(t);
  const { take, call, status } = await connect();
  const old = await take(1);
  const force = () => call("browser_takeover_tab", { tabNumber: 3, force: true });
  assert.equal((await force()).pid, old.pid);
  upgrade("updated");
  assert.match((await force()).message, /Restart/);
  assert.equal((await status()).pid, old.pid);
  assert.match((await call("abort", {})).message, /not replayed/);
  const current = await force();
  assert.notEqual(current.pid, old.pid);
  assert.deepEqual(current.args, { tabNumber: 3, force: true });
  assert.equal(calls().length, 3);
});
