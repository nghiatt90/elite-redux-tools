#!/bin/bash
# Build the ROM in a source copy. Env: ER_SRC_DIR (eliteredux-source worktree, patched, proto + tools/poryscript installed),
# ER_TOOLCHAIN (arm-gnu-toolchain-13.3.rel1 dir), ER_KOTLIN_BIN (kotlinc/bin dir), ER_BUILD_LOG (default $ER_SRC_DIR/../build.log).
: "${ER_SRC_DIR:?set ER_SRC_DIR to the eliteredux-source copy}"
TC=${ER_TOOLCHAIN:-$HOME/toolchains/arm-gnu-toolchain-13.3.rel1-x86_64-arm-none-eabi}
LOG=${ER_BUILD_LOG:-$ER_SRC_DIR/../build.log}
[ -n "$ER_KOTLIN_BIN" ] && export PATH=$ER_KOTLIN_BIN:$PATH
export JAVA_HOME=${JAVA_HOME:-/usr/lib/jvm/java-21-openjdk-amd64}
export GAME_VERSION=EMERALD GAME_REVISION=0 GAME_LANGUAGE=ENGLISH
start=$(date +%s)
make -k -C "$ER_SRC_DIR" -j8 TOOLCHAIN=$TC "$@" > "$LOG" 2>&1
rc=$?
end=$(date +%s)
echo "exit=$rc wall=$((end-start))s" | tee -a "$LOG"
