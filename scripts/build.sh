#!/usr/bin/env bash
# Build this extension inside a throwaway checkout of the upstream monorepo.
#
# The monorepo owns the Gradle plugins (:core, :lib:playlistutils, build-logic) that this
# module compiles against, so it is cloned at build time instead of being vendored into
# git. Our module is copied over the upstream one at the same relative path, and the
# settings file is narrowed to this single module (see BUILDING.md, gotcha 1).
#
# Usage:
#   ./scripts/build.sh [--rerun]
#   TASK=compileDebugKotlin ./scripts/build.sh
#   VENDOR=/path/to/checkout ./scripts/build.sh
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODULE_REL="src/ru/animelib"
VENDOR="${VENDOR:-$REPO/vendor/anime-extensions}"
UPSTREAM_URL="${UPSTREAM_URL:-https://github.com/yuzono/anime-extensions.git}"
BASELINE="${BASELINE:-b549368e0481de15c18b7bf47fe753ecf4f02115}"
TASK="${TASK:-assembleDebug}"
RERUN=""
SDK_DEFAULT="$HOME/Library/Android/sdk"

for arg in "$@"; do
  case "$arg" in
    --rerun) RERUN="--rerun-tasks" ;;
    *) echo "unknown option: $arg (supported: --rerun)" >&2; exit 2 ;;
  esac
done

# ---------------------------------------------------------------- 1. vendor checkout
if [ ! -d "$VENDOR/.git" ]; then
  echo "==> cloning upstream into $VENDOR"
  mkdir -p "$(dirname "$VENDOR")"
  git clone --quiet --filter=blob:none "$UPSTREAM_URL" "$VENDOR"
else
  echo "==> reusing $VENDOR"
  git -C "$VENDOR" fetch --quiet origin master || true
fi

echo "==> resetting vendor to baseline $BASELINE"
git -C "$VENDOR" checkout --quiet --detach "$BASELINE"
# Restore tracked files (settings.gradle.kts may be narrowed from a previous run, the module
# may be overwritten) and drop untracked build output, so every run starts from pristine base.
git -C "$VENDOR" restore --quiet --source=HEAD --worktree -- .
git -C "$VENDOR" clean -fdq -- "$MODULE_REL" settings.gradle.kts

# ---------------------------------------------------------------- 2. drop our module in
echo "==> copying $MODULE_REL from this repo over the upstream module"
rsync -a --delete --exclude 'build/' --exclude '.gradle/' \
  "$REPO/$MODULE_REL/" "$VENDOR/$MODULE_REL/"

# ---------------------------------------------------------------- 3. narrow settings
# Anchor is the bare call at column 0; the function definition line starts with `fun `,
# so it cannot be confused. Refuses to proceed if the call is not found exactly once.
echo "==> narrowing settings.gradle.kts to this module"
python3 - "$VENDOR/settings.gradle.kts" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
call = "\nloadAllIndividualExtensions()\n"
narrowed = '\nloadIndividualExtension("ru", "animelib")\n'

if narrowed in text and call not in text:
    print("   already narrowed")
    sys.exit(0)
if text.count(call) != 1:
    sys.exit(f"ANCHOR FAIL: {call.strip()!r} found {text.count(call)} times, expected 1")
path.write_text(text.replace(call, narrowed), encoding="utf-8")
print("   loadAllIndividualExtensions() -> loadIndividualExtension(\"ru\", \"animelib\")")
PY

# ---------------------------------------------------------------- 4. toolchain
if [ ! -f "$VENDOR/local.properties" ] || ! grep -q '^sdk.dir=' "$VENDOR/local.properties"; then
  SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$SDK_DEFAULT}}"
  if [ ! -d "$SDK" ]; then
    echo "Android SDK not found at $SDK — set ANDROID_HOME or write vendor/local.properties" >&2
    exit 1
  fi
  printf 'sdk.dir=%s\n' "$SDK" > "$VENDOR/local.properties"
  echo "==> wrote vendor/local.properties (sdk.dir=$SDK)"
fi

if [ -z "${JAVA_HOME:-}" ]; then
  for candidate in "$HOME/jvm/jdk-25.0.5.1+2/Contents/Home" "$HOME/jvm/jdk-25.0.5.1+2"; do
    if [ -x "$candidate/bin/java" ]; then
      export JAVA_HOME="$candidate"
      echo "==> JAVA_HOME=$JAVA_HOME"
      break
    fi
  done
fi
if [ -z "${JAVA_HOME:-}" ]; then
  echo "JDK 25 not found: set JAVA_HOME (upstream CI requires Java 25)" >&2
  exit 1
fi

# ---------------------------------------------------------------- 5. build
# Gradle project paths use colons, not slashes: src/ru/animelib -> :src:ru:animelib
GRADLE_MODULE=":${MODULE_REL//\//:}"
echo "==> ./gradlew $GRADLE_MODULE:$TASK $RERUN"
"$VENDOR/gradlew" -p "$VENDOR" "$GRADLE_MODULE:$TASK" $RERUN

# ---------------------------------------------------------------- 6. collect artefacts
OUT="$REPO/dist"
mkdir -p "$OUT"
# Portable across bash 3.2 (macOS /bin/bash) and bash 5.
FOUND="$(find "$VENDOR/$MODULE_REL/build/outputs" -name '*.apk' -print)"
if [ -z "$FOUND" ]; then
  echo "no APK produced (task=$TASK) — artefacts are in vendor/$MODULE_REL/build" >&2
  exit 1
fi
FIRST=""
while IFS= read -r apk; do
  [ -n "$apk" ] || continue
  [ -n "$FIRST" ] || FIRST="$(basename "$apk")"
  cp -f "$apk" "$OUT/"
  echo "==> $(basename "$apk")  $(( $(wc -c < "$apk") / 1024 )) KiB -> dist/"
done <<< "$FOUND"

cat <<EOF

Next:
  ./scripts/check.sh                            # offline guards + secret scan
  adb install -r dist/$FIRST                    # debug signature: uninstall the store build first
EOF
