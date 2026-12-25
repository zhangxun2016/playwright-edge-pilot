#!/bin/sh
set -eu
pilot_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
exec "${PLAYWRIGHT_EDGE_PILOT_NODE:-node}" "$pilot_dir/launch.cjs" "$@"
