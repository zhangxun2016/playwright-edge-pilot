import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { compileFunction } from "node:vm";
import { randomBytes } from "node:crypto";
import { install } from "../backup-host.mjs";
import pilot from "../takeover.cjs";
import setup from "../setup.cjs";
import pair from "../pair.cjs";

const env = { SystemRoot: "C:\\Windows", "ProgramFiles(x86)": "C:\\Program Files (x86)",
  ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "D:\\用户\\Test 用户\\AppData\\Local" };
const suffix = "Microsoft\\Edge\\Application\\msedge.exe";
const edge = win32.join(env["ProgramFiles(x86)"], suffix);

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "Pilot 本地 测试-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("Windows selects visible stable Edge in the same session, including per-user paths", () => {
  for (const root of [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA]) {
    const exe = win32.join(root, suffix);
    const run = (file, args, options) => {
      assert.equal(file, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
      assert.deepEqual(args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
      assert.match(args[3], /SessionId -eq \$session/);
      assert.match(args[3], /MainWindowHandle -ne 0/);
      assert.match(args[3], /Count -ne 1/);
      assert.equal(options.shell, false);
      assert.equal(options.windowsHide, true);
      return { status: 0, stdout: exe + "\r\n" };
    };
    for (const opening of [true, false]) assert.equal(pilot.runningEdge(opening, "win32", run, env), exe);
  }
});

test("Windows does not fall back to a fresh browser for missing, ambiguous or unexpected processes", () => {
  for (const stdout of ["", edge + "\r\n" + edge, "msedge.exe", "C:\\Temp\\msedge.exe",
    edge.replace("Edge\\", "Edge Beta\\"), edge + " --extra", edge.replace("msedge.exe", "chrome.exe")])
    assert.throws(() => pilot.runningEdge(false, "win32", () => ({ status: 0, stdout }), env), /Edge/);
  for (const status of [null, 1, 3])
    assert.throws(() => pilot.runningEdge(true, "win32", () => ({ status, stdout: edge }), env), /Edge/);
  assert.throws(() => pilot.runningEdge(false, "linux"), /macOS or Windows/);
});

test("macOS still checks for a running application and checks visible windows before opening a tab", () => {
  const jobs = [];
  const run = file => { jobs.push(file); return { status: 0, stdout: "yes\n" }; };
  assert.equal(pilot.runningEdge(false, "darwin", run), undefined);
  pilot.runningEdge(true, "darwin", run);
  assert.deepEqual(jobs, ["/usr/bin/pgrep", "/usr/bin/pgrep", "/usr/bin/osascript"]);
  assert.throws(() => pilot.runningEdge(true, "darwin", () => ({ status: 1 })), /Open Microsoft Edge/);
});

// Run the installed connection code up to the OS boundary. No real browser.
test("Windows patched Playwright uses the detected executable, the intended profile and background flags", () => {
  const bundle = readFileSync(new URL("../node_modules/playwright-core/lib/coreBundle.js", import.meta.url), "utf8");
  const source = bundle.match(/function openConnectPageInBrowser\([\s\S]+?\n\}/)[0];
  const build = compileFunction("return " + source, ["require", "registry", "playwrightExtensionId",
    "pilotTabProof", "import_child_process2"]);
  let result;
  const launch = build(name => {
    assert.equal(name, "../../../takeover.cjs");
    return { runningEdge: opening => {
      assert.equal(opening, true);
      return pilot.runningEdge(opening, "win32", () => ({ status: 0, stdout: edge }), env);
    } };
  }, { isChromiumAlias: () => false }, "test", () => "test-proof", {
    spawn(file, args, options) {
      result = { file, args, options };
      return { on() {}, unref() {} };
    }
  });
  const target = { openUrl: "https://example.test/中文?key=1&n=2" };
  launch("ws://127.0.0.1:5555/extension/test", { channel: "msedge", target, profileDirectory: "Profile 7",
    token: "dummy-value", executablePath: "unexpected.exe" });
  assert.equal(result.file, edge);
  assert.deepEqual(result.args.slice(0, 2), ["--profile-directory=Profile 7", "--open-in-background"]);
  assert.equal(result.options.windowsHide, true);
  assert.equal(result.options.shell, false);
  const url = new URL(result.args[2]);
  assert.equal(url.searchParams.get("openUrl"), target.openUrl);
  assert.equal(url.searchParams.get("background"), "true");
  assert.equal(url.href.includes("dummy-value"), false);
});

test("Windows backup registration is only for this user and extension, with no registry access during tests", t => {
  const dir = temporary(t);
  const calls = [];
  const file = install(dir, true, (...args) => calls.push(args), "C:\\Program Files\\nodejs\\node.exe");
  assert.equal(calls.length, 1);
  const [reg, args, options] = calls[0];
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(win32.basename(reg), "reg.exe");
  assert.deepEqual(args, ["add", "HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\" + manifest.name,
    "/ve", "/t", "REG_SZ", "/d", file, "/f"]);
  assert.equal(options.shell, false);
  assert.deepEqual(manifest.allowed_origins, ["chrome-extension://fhdncmdehkeaofpchfpaecgmgbipajol/"]);
  const cmd = readFileSync(manifest.path, "utf8");
  assert.ok(cmd.includes('"C:\\Program Files\\nodejs\\node.exe" "%~dp0backup-host.mjs" "%~1"\r\n'));
  assert.doesNotMatch(cmd, /token|powershell/i);
});

test("pairing accepts the extension clipboard format without replacing an existing token by default", t => {
  const dir = temporary(t);
  const file = join(dir, "playwright-edge-pilot.token");
  const first = randomBytes(32).toString("base64url");
  const next = randomBytes(32).toString("base64url");
  pair.saveToken(dir, "PLAYWRIGHT_MCP_EXTENSION_TOKEN=" + first + "\r\n", false);
  assert.throws(() => pair.saveToken(dir, next, false), { code: "EEXIST" });
  assert.throws(() => pair.saveToken(dir, "too short", true));
  assert.equal(readFileSync(file, "utf8"), first);
  pair.saveToken(dir, next, true);
  assert.equal(readFileSync(file, "utf8"), next);
  assert.deepEqual(readdirSync(dir), ["playwright-edge-pilot.token"]);
});

test("the installer handles CRLF and rejects unexpected patch context or lengths", () => {
  const bundle = "node_modules/playwright-core/lib/coreBundle.js";
  const patch = ["--- a/" + bundle, "+++ b/" + bundle, "@@ -2,2 +2,2 @@", "-old", "+new", " last", ""].join("\r\n");
  const input = "first\r\nold\r\nlast\r\n";
  assert.equal(setup.applyPatch(input, patch), "first\nnew\nlast\n");
  assert.throws(() => setup.applyPatch(input, patch.replace("-old", "-stale")));
  assert.throws(() => setup.applyPatch(input, patch.replace("+2,2", "+2,3")));
  assert.throws(() => setup.applyPatch(input, patch.replace(bundle, "other")));
});
