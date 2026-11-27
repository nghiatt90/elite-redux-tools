#!/bin/bash
# serial (one process) lookahead-decision re-run for the fights given as arguments: n=2 battles each, K=4
HERE=$(dirname "$(readlink -f "$0")")
export LD_LIBRARY_PATH=${ER_C_ENGINE_HOME:-$HOME/er-c-engine}/lib
export ER_LEVEL=80
for f in "$@"; do
  bash "$HERE/waitquiet.sh" 300
  echo "== fight $f serial start load $(cut -d' ' -f1-3 /proc/loadavg)"
  python3 -I "$HERE/bench_c.py" $f 2 40000 4 1 _ser | tail -1
done
