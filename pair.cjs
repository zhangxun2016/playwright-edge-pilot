"use strict";

const fs = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");

function saveToken(dir, raw, replace) {
  const token = raw.trim().replace(/^PLAYWRIGHT_MCP_EXTENSION_TOKEN=/, "");
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("令牌格式不正确，未保存。");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "playwright-edge-pilot.token");
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, token, { mode: 0o600, flag: "wx" });
    if (replace) fs.renameSync(tmp, file);
    else fs.linkSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function pair() {
  const dir = join(homedir(), ".codex");
  const replace = process.argv.includes("--replace");
  if (!replace && fs.existsSync(join(dir, "playwright-edge-pilot.token"))) {
    console.log("已保留原配对。如需更换令牌，请运行 node pair.cjs --replace");
    return;
  }
  const input = process.stdin;
  if (!input.isTTY) {
    console.error("请在本机交互式终端中运行 node pair.cjs。");
    process.exitCode = 1;
    return;
  }
  let raw = "";
  input.setRawMode(true);
  console.log("请粘贴本机 Pilot 管理页复制的 Token 并按回车。输入不会显示，按 Ctrl+C 取消。");
  input.setEncoding("utf8");
  input.on("data", function receive(data) {
    raw += data;
    if (!/[\r\n\x03]/.test(raw) && raw.length < 160) return;
    input.off("data", receive);
    input.setRawMode(false);
    input.pause();
    if (raw.includes("\x03")) { process.exitCode = 1; return; }
    try {
      saveToken(dir, raw, replace);
      console.log("本机配对完成。请清除剪贴板中的令牌，配置或重启助手的 MCP 服务。");
    } catch (error) {
      console.error("配对失败。", error.message);
      process.exitCode = 1;
    }
  });
}

module.exports = { saveToken };
if (require.main === module) pair();
