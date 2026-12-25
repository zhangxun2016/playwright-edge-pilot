#!/bin/sh
set -eu
pilot_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
exec node "$pilot_dir/setup.cjs" "$@"
