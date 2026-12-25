"use strict";

const fs = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

const bundle = join(__dirname, "node_modules/playwright-core/lib/coreBundle.js");
const tokenFile = join(homedir(), ".codex", "playwright-edge-pilot.token");
if (!fs.existsSync(bundle) || !fs.readFileSync(bundle, "utf8").includes("pilotLauncher.runningEdge")) {
  console.error("Run node setup.cjs in the Playwright Edge URL Pilot directory first.");
  process.exit(1);
}
if (fs.existsSync(tokenFile))
  process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN = fs.readFileSync(tokenFile, "utf8").trim();

// Keep explicit CLI modes intact. The normal stdio service supervises its worker.
const entry = process.argv.length > 2 ? "./node_modules/@playwright/mcp/cli.js" : "./pilot-stdio.cjs";
process.argv.splice(2, 0, "--extension", "--browser", "msedge", "--background");
require(entry);
