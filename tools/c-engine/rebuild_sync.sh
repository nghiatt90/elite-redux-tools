#!/bin/bash
# copy the freshly built patched ROM from ER_SRC_DIR into $ER_C_ENGINE_HOME/built_patched, regenerate syms_map.json, re-take boot.state
HERE=$(dirname "$(readlink -f "$0")")
: "${ER_SRC_DIR:?}"
H=${ER_C_ENGINE_HOME:-$HOME/er-c-engine}
cp "$ER_SRC_DIR"/pokeemerald_modern.{gba,elf,map} "$H/built_patched/"
python3 -I "$HERE/mapsyms.py" "$H/built_patched/pokeemerald_modern.elf" "$H/built_patched/syms_map.json" > /dev/null
cd "$H/built_patched" || exit 1
printf 'frames 900\nsavefile boot.state\n' > boot2.txt
LD_LIBRARY_PATH=$H/lib "$H/harness2" pokeemerald_modern.gba boot2.txt
echo synced
