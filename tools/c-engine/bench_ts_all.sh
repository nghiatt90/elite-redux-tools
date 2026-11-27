#!/bin/bash
# usage: bench_ts_all.sh <N battles> <NDEC lookahead battles> <K>   runs ts/speed.test.ts for all six fights, one vitest process at a time
HERE=$(dirname "$(readlink -f "$0")")
REPO=$(dirname "$(dirname "$HERE")")
export N=$1 NDEC=$2 K=$3
for f in 0 1 2 3 4 5; do
  bash "$HERE/waitquiet.sh" 120
  echo "== TS fight $f start load $(cut -d' ' -f1-3 /proc/loadavg)"
  FIGHT=$f "$REPO/web/node_modules/.bin/vitest" run --config "$HERE/ts/vitest.config.mjs" --root "$HERE/ts" speed 2>&1 | grep -E "Tests|FAIL|Error"
  echo "   end load $(cut -d' ' -f1-3 /proc/loadavg)"
done
