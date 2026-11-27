#!/bin/bash
# usage: try_commit.sh <commit>
# Env: ER_SRC_DIR (eliteredux-source worktree), ER_CONFIG_DIR (er-config clone), ER_PORYSCRIPT_DIR (poryscript-linux dir)
: "${ER_SRC_DIR:?}" "${ER_CONFIG_DIR:?}"
HERE=$(dirname "$(readlink -f "$0")")
PORY=${ER_PORYSCRIPT_DIR:-$HOME/toolchains/poryscript/poryscript-linux}
LOG=${ER_BUILD_LOG:-$ER_SRC_DIR/../build.log}
C=$1
cd "$ER_SRC_DIR" || exit 1
git checkout -f -q $C || exit 1
SHA=$(git ls-tree $C proto | awk '{print $3}')
echo "commit $C er-config $SHA"
rm -rf proto include/generated asm/generated tools/codegen/timestamp
mkdir -p proto
git -C "$ER_CONFIG_DIR" archive $SHA | tar -x -C proto
mkdir -p tools/poryscript
cp "$PORY/poryscript" "$PORY/command_config.json" "$PORY/font_config.json" tools/poryscript/
bash "$HERE/build_rom.sh" SCRIPT=tools/poryscript/poryscript
tail -3 "$LOG"
grep -c "error:" "$LOG"
