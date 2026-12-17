#!/bin/bash
# One-command rebuild of the patched C engine ROM ($ER_C_ENGINE_HOME/built_patched/pokeemerald_modern.*).
# usage: bash tools/c-engine/rom_refresh.sh [--dry-run]
# Env: ER_C_ENGINE_HOME (default $HOME/er-c-engine), ER_SRC_DIR (default $ER_C_ENGINE_HOME/src-bdebcbb),
#      ER_UP_SRC (default $REPO/pipeline/.upstream/eliteredux-source), ER_UP_CONFIG (default $REPO/pipeline/.upstream/er-config),
#      ER_TOOLCHAIN, ER_KOTLIN_BIN, JAVA_HOME (as build_rom.sh), ER_PORYSCRIPT_DIR (default $HOME/toolchains/poryscript/poryscript-linux).
set -euo pipefail

DRY=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    *) echo "usage: $0 [--dry-run]" >&2; exit 2 ;;
  esac
done

HERE=$(dirname "$(readlink -f "$0")")
REPO=$(dirname "$(dirname "$HERE")")

ER_C_ENGINE_HOME=${ER_C_ENGINE_HOME:-$HOME/er-c-engine}
ER_SRC_DIR=${ER_SRC_DIR:-$ER_C_ENGINE_HOME/src-bdebcbb}
ER_PORYSCRIPT_DIR=${ER_PORYSCRIPT_DIR:-$HOME/toolchains/poryscript/poryscript-linux}
export ER_C_ENGINE_HOME ER_SRC_DIR
if [ -n "${ER_TOOLCHAIN:-}" ]; then export ER_TOOLCHAIN; fi
if [ -n "${ER_KOTLIN_BIN:-}" ]; then export ER_KOTLIN_BIN; fi
if [ -n "${JAVA_HOME:-}" ]; then export JAVA_HOME; fi

UP_SRC=${ER_UP_SRC:-$REPO/pipeline/.upstream/eliteredux-source}
UP_CONFIG=${ER_UP_CONFIG:-$REPO/pipeline/.upstream/er-config}
SRC_COMMIT=bdebcbb
CONFIG_COMMIT=1b8e2cc
PATCH=$HERE/harness_entry.patch

# Print the git clone source for an upstream dir: blobless clone from the real remote when the
# upstream is a partial clone (promisor=true), otherwise the local dir itself. In --dry-run the
# dir may not exist, in which case print the dir without calling git.
clone_args() {
  local dir=$1
  if [ -e "$dir/.git" ]; then
    local promisor
    promisor=$(git -C "$dir" config --get remote.origin.promisor 2>/dev/null || true)
    if [ "$promisor" = "true" ]; then
      local url
      url=$(git -C "$dir" config --get remote.origin.url)
      echo "--filter=blob:none $url"
      return 0
    fi
  fi
  echo "$dir"
}

if [ "$DRY" = 0 ]; then
  if [ ! -e "$UP_SRC/.git" ]; then
    echo "ERROR: upstream source clone missing: $UP_SRC" >&2
    exit 1
  fi
  if [ ! -e "$UP_CONFIG/.git" ]; then
    echo "ERROR: upstream er-config clone missing: $UP_CONFIG" >&2
    exit 1
  fi
fi

START=$(date +%s)

echo "== 1/7 source copy: $ER_SRC_DIR at $SRC_COMMIT"
if [ -e "$ER_SRC_DIR/.git" ]; then
  echo "git -C $ER_SRC_DIR reset --hard $SRC_COMMIT"
  echo "git -C $ER_SRC_DIR clean -fdx -e /build/"
  if [ "$DRY" = 0 ]; then
    git -C "$ER_SRC_DIR" reset --hard "$SRC_COMMIT"
    git -C "$ER_SRC_DIR" clean -fdx -e /build/
  fi
else
  SRC_CLONE_ARGS=$(clone_args "$UP_SRC")
  echo "git clone --no-checkout $SRC_CLONE_ARGS $ER_SRC_DIR"
  echo "git -C $ER_SRC_DIR checkout --detach $SRC_COMMIT"
  if [ "$DRY" = 0 ]; then
    mkdir -p "$(dirname "$ER_SRC_DIR")"
    git clone --no-checkout $SRC_CLONE_ARGS "$ER_SRC_DIR"
    git -C "$ER_SRC_DIR" checkout --detach "$SRC_COMMIT"
  fi
fi

echo "== 2/7 proto/config: $ER_SRC_DIR/proto at $CONFIG_COMMIT (from $UP_CONFIG)"
if [ ! -e "$ER_SRC_DIR/proto/.git" ]; then
  CONFIG_CLONE_ARGS=$(clone_args "$UP_CONFIG")
  echo "rm -rf $ER_SRC_DIR/proto"
  echo "git clone $CONFIG_CLONE_ARGS $ER_SRC_DIR/proto"
  if [ "$DRY" = 0 ]; then
    rm -rf "$ER_SRC_DIR/proto"
    git clone $CONFIG_CLONE_ARGS "$ER_SRC_DIR/proto"
  fi
fi
echo "git -C $ER_SRC_DIR/proto checkout --detach $CONFIG_COMMIT"
if [ "$DRY" = 0 ]; then
  git -C "$ER_SRC_DIR/proto" checkout --detach "$CONFIG_COMMIT"
fi

echo "== 3/7 poryscript: symlink $ER_PORYSCRIPT_DIR/{poryscript,command_config.json,font_config.json} into $ER_SRC_DIR/tools/poryscript/"
echo "mkdir -p $ER_SRC_DIR/tools/poryscript"
echo "ln -sfn $ER_PORYSCRIPT_DIR/poryscript $ER_SRC_DIR/tools/poryscript/poryscript"
echo "ln -sfn $ER_PORYSCRIPT_DIR/command_config.json $ER_SRC_DIR/tools/poryscript/command_config.json"
echo "ln -sfn $ER_PORYSCRIPT_DIR/font_config.json $ER_SRC_DIR/tools/poryscript/font_config.json"
if [ "$DRY" = 0 ]; then
  mkdir -p "$ER_SRC_DIR/tools/poryscript"
  ln -sfn "$ER_PORYSCRIPT_DIR/poryscript" "$ER_SRC_DIR/tools/poryscript/poryscript"
  ln -sfn "$ER_PORYSCRIPT_DIR/command_config.json" "$ER_SRC_DIR/tools/poryscript/command_config.json"
  ln -sfn "$ER_PORYSCRIPT_DIR/font_config.json" "$ER_SRC_DIR/tools/poryscript/font_config.json"
fi

echo "== 4/7 apply $PATCH"
echo "git -C $ER_SRC_DIR apply --check $PATCH"
echo "git -C $ER_SRC_DIR apply $PATCH"
if [ "$DRY" = 0 ]; then
  if ! git -C "$ER_SRC_DIR" apply --check "$PATCH"; then
    echo "ERROR: $PATCH does not apply cleanly to $ER_SRC_DIR ($SRC_COMMIT); refusing to continue" >&2
    exit 1
  fi
  git -C "$ER_SRC_DIR" apply "$PATCH"
fi

echo "== 5/7 build: bash $HERE/build_rom.sh SCRIPT=tools/poryscript/poryscript"
if [ "$DRY" = 0 ]; then
  if ! bash "$HERE/build_rom.sh" SCRIPT=tools/poryscript/poryscript; then
    echo "ERROR: build_rom.sh failed; see ${ER_BUILD_LOG:-$ER_SRC_DIR/../build.log}" >&2
    exit 1
  fi
  if [ ! -f "$ER_SRC_DIR/pokeemerald_modern.gba" ]; then
    echo "ERROR: $ER_SRC_DIR/pokeemerald_modern.gba missing after build_rom.sh" >&2
    exit 1
  fi
fi

STAMP=$(date +%Y%m%d-%H%M)
BACKUP=$ER_C_ENGINE_HOME/built_patched.prev-$STAMP
echo "== 6/7 backup and sync: cp -aT $ER_C_ENGINE_HOME/built_patched $BACKUP; bash $HERE/rebuild_sync.sh"
if [ "$DRY" = 0 ]; then
  if [ -d "$ER_C_ENGINE_HOME/built_patched" ]; then
    cp -aT "$ER_C_ENGINE_HOME/built_patched" "$BACKUP"
  else
    echo "note: $ER_C_ENGINE_HOME/built_patched missing; skipping backup" >&2
  fi
  bash "$HERE/rebuild_sync.sh"
fi

echo "== 7/7 sha256 and summary"
if [ "$DRY" = 0 ]; then
  SHA=$(sha256sum "$ER_C_ENGINE_HOME/built_patched/pokeemerald_modern.gba" | awk '{print $1}')
  END=$(date +%s)
  echo "ROM_REFRESH OK $SHA $((END - START))"
else
  echo "[dry-run] ROM_REFRESH OK <sha256> <wall seconds>"
fi
