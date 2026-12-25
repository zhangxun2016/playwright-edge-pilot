"use strict";

const fs = require("node:fs");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");

const bundle = "node_modules/playwright-core/lib/coreBundle.js";

// Apply only our single, version-locked unified diff. Windows needs neither
// Git Bash nor patch.exe. A mismatch must fail before the bundle is written.
function applyPatch(source, patch) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const [paths, ...blocks] = patch.replace(/\r\n/g, "\n").split(/^@@ /m);
  if (paths !== "--- a/" + bundle + "\n+++ b/" + bundle + "\n" || !blocks.length)
    throw new Error("无法识别 Pilot 补丁。");
  const result = [];
  let cursor = 0;
  for (const block of blocks) {
    const [header, ...edits] = block.replace(/\n$/, "").split("\n");
    const match = /^-(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(header);
    if (!match) throw new Error("补丁格式异常。");
    const [, oldLine, oldSize, newLine, newSize] = match.map(Number);
    const start = oldLine - 1;
    if (start < cursor || start > lines.length) throw new Error("补丁行号异常。");
    for (; cursor < start; cursor++) result.push(lines[cursor]);
    if (result.length !== newLine - 1) throw new Error("补丁位置不匹配。");
    for (const edit of edits) {
      const op = edit[0] || " "; // Blank context lines may omit the space.
      const value = edit.slice(1);
      if (!" +-".includes(op)) throw new Error("补丁内容异常。");
      if (op !== "+" && lines[cursor++] !== value)
        throw new Error("Playwright 依赖版本不匹配，补丁在第 " + cursor + " 行停止。");
      if (op !== "-") result.push(value);
    }
    if (cursor !== start + oldSize || result.length !== newLine - 1 + newSize)
      throw new Error("补丁长度不匹配。");
  }
  return result.concat(lines.slice(cursor)).join("\n");
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: __dirname, stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("执行失败 " + command + " " + args.join(" "));
}

function install() {
  if (!["win32", "darwin"].includes(process.platform)) throw new Error("请在 Windows 或 macOS 上安装。");
  if (Number(process.versions.node.split(".")[0]) < 20) throw new Error("请安装 Node.js 20 或更新版本。");
  const args = ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"];
  if (process.argv.includes("--offline") || fs.existsSync(join(__dirname, "offline"))) args.push("--offline");
  if (process.platform === "win32") {
    // npm.cmd needs cmd.exe. Only pass constant switches, never user input.
    run(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm.cmd " + args.join(" ")]);
  } else {
    run("npm", args);
  }
  const read = file => fs.readFileSync(join(__dirname, file), "utf8");
  const output = applyPatch(read(bundle), read("patches/playwright-core.patch"));
  if (!output.includes("pilotLauncher.runningEdge") || !output.includes("target.force"))
    throw new Error("Pilot 补丁不完整。");
  fs.writeFileSync(join(__dirname, bundle), output);
  for (const file of [bundle, "launch.cjs", "takeover.cjs", "pilot-transport.cjs", "pilot-stdio.cjs"])
    run(process.execPath, ["--check", file]);
  if (process.argv.includes("--test")) run(process.execPath, ["--test"]);
  run(process.execPath, ["backup-host.mjs", "--install"]);
  const mcp = { command: process.execPath, args: [join(__dirname, "launch.cjs")] };
  console.log("Pilot 安装完成。请在 Edge 加载以下扩展目录，再运行 node pair.cjs 配对。");
  console.log(join(__dirname, "extension"));
  console.log("\nCodex 配置\n[mcp_servers.playwright_edge_pilot]\ncommand = " +
    JSON.stringify(mcp.command) + "\nargs = " + JSON.stringify(mcp.args));
  console.log("\nMCP JSON 配置\n" + JSON.stringify({ mcpServers: { playwright_edge_pilot: mcp } }, null, 2));
}

module.exports = { applyPatch };
if (require.main === module) {
  try { install(); }
  catch (error) { console.error("Pilot 安装未完成。", error.message); process.exitCode = 1; }
}
