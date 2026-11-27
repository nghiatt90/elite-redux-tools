#!/bin/bash
HERE=$(dirname "$(readlink -f "$0")")
ER_C_ENGINE_HOME=${ER_C_ENGINE_HOME:-$HOME/er-c-engine}
export ER_LEVEL=80
export NOSW=1
for f in 0 2 4; do
  python3 -I "$HERE/batch.py" $f 16 4 $((7000 + f * 100)) >> "$ER_C_ENGINE_HOME/table.txt" 2>&1
done
echo ALLDONE >> "$ER_C_ENGINE_HOME/table.txt"
