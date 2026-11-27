#!/bin/bash
HERE=$(dirname "$(readlink -f "$0")")
for f in 0 2 4; do
  python3 -I "$HERE/t_sw100.py" $f 40 &
done
wait
