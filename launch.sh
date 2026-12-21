#!/bin/sh
set -eu

pilot_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
bundle="$pilot_dir/node_modules/playwright-core/lib/coreBundle.js"
if [ ! -f "$bundle" ] || [ ! -f "$pilot_dir/takeover.cjs" ] || [ ! -f "$pilot_dir/pilot-transport.cjs" ] || ! grep -q 'pilot-transport.cjs' "$bundle" || ! grep -q 'target.force' "$bundle"; then
  printf '%s\n' 'Run sh setup.sh in the Playwright Edge URL Pilot directory first.' >&2
  exit 1
fi

token_file="$HOME/.codex/playwright-edge-pilot.token"
if [ -r "$token_file" ]; then
  PLAYWRIGHT_MCP_EXTENSION_TOKEN=$(cat "$token_file")
  export PLAYWRIGHT_MCP_EXTENSION_TOKEN
fi

# Supervise the shared stdio configuration. Keep explicit CLI modes intact.
entry="$pilot_dir/pilot-stdio.cjs"
if [ "$#" -gt 0 ]; then
  entry="$pilot_dir/node_modules/@playwright/mcp/cli.js"
fi
exec "${PLAYWRIGHT_EDGE_PILOT_NODE:-node}" "$entry" \
  --extension --browser msedge --background "$@"
