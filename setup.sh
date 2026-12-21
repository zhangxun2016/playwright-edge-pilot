#!/bin/sh
set -eu

pilot_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
cd "$pilot_dir"
npm ci --ignore-scripts --no-audit --no-fund
patch -p1 -N -F 0 -s < patches/playwright-core.patch
node --check node_modules/playwright-core/lib/coreBundle.js
node --check pilot-transport.cjs
node --check pilot-stdio.cjs
if [ "$(uname -s)" = Darwin ]; then
  node backup-host.mjs --install
fi
