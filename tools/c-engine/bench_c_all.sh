#!/bin/bash
# usage: bench_c_all.sh <n> <seedbase> <k> <procs> [tag]   runs all six fights in sequence, waits for a quiet machine before each fight
# and prints load before/after each fight plus the number of vitest processes seen at the end
HERE=$(dirname "$(readlink -f "$0")")
export LD_LIBRARY_PATH=${ER_C_ENGINE_HOME:-$HOME/er-c-engine}/lib
export ER_LEVEL=80
for f in 0 1 2 3 4 5; do
  bash "$HERE/waitquiet.sh" 300
  echo "== fight $f start load $(cut -d' ' -f1-3 /proc/loadavg)"
  python3 -I "$HERE/bench_c.py" $f "$1" "$2" "$3" "$4" "$5" | tail -1
  echo "   end load $(cut -d' ' -f1-3 /proc/loadavg) vitest node procs $(ps -C node -o args= | grep -c vitest)"
done
