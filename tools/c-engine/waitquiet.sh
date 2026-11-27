#!/bin/bash
# wait (up to $1 seconds, default 300) until no vitest worker node process exists and the 1-minute load average is under 3.0;
# exits 1 (and says so) if the machine never got quiet, so the caller can flag the block as loaded
max=${1:-300}
waited=0
while [ $waited -lt $max ]; do
  l=$(cut -d' ' -f1 /proc/loadavg)
  n=$(ps -C node -o args= | grep -c 'vitest')
  if [ "$n" = "0" ] && awk "BEGIN{exit !($l < 3.0)}"; then
    echo "quiet after ${waited}s (load $l)"
    exit 0
  fi
  sleep 5
  waited=$((waited + 5))
done
echo "NOT quiet after ${max}s (load $(cut -d' ' -f1 /proc/loadavg), vitest node procs $(ps -C node -o args= | grep -c 'vitest'))"
exit 1
