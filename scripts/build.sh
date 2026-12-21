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
#   TASK=assembleRelease SIGNING_KEY_B64=<base64> ./scripts/build.sh
#   VENDOR=/path/to/checkout ./scripts/build.sh
#
# Signing: ExtensionPlugin.kt:76-91 reads signingkey.jks from the monorepo root plus
# KEY_STORE_PASSWORD / ALIAS / KEY_PASSWORD from the environment, and falls back to the
# debug key when the file is absent. So SIGNING_KEY_B64 is optional here in exactly the
# same way it is upstream: unset means a debug-signed artefact, never a silent failure.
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
# Drop a keystore left over by a previous run: reusing it silently would sign this build
# with a key nobody asked for. It is re-created below only if SIGNING_KEY_B64 is provided.
rm -f "$VENDOR/signingkey.jks"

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
if [ -n "${SIGNING_KEY_B64:-}" ]; then
  printf '%s' "$SIGNING_KEY_B64" | base64 -d > "$VENDOR/signingkey.jks"
  chmod 600 "$VENDOR/signingkey.jks"
  echo "==> vendor/signingkey.jks written ($(wc -c < "$VENDOR/signingkey.jks") bytes)"
  # ExtensionPlugin reads these three from the environment. Export them explicitly so the
  # values reach the Gradle daemon regardless of how it was started.
  : "${ALIAS:?SIGNING_KEY_B64 given but ALIAS is unset}"
  : "${KEY_STORE_PASSWORD:?SIGNING_KEY_B64 given but KEY_STORE_PASSWORD is unset}"
  : "${KEY_PASSWORD:?SIGNING_KEY_B64 given but KEY_PASSWORD is unset}"
  export ALIAS KEY_STORE_PASSWORD KEY_PASSWORD
  unset SIGNING_KEY_B64
else
  echo "==> no SIGNING_KEY_B64: release builds will be debug-signed (ExtensionPlugin fallback)"
fi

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
# TASK may hold several tasks separated by spaces; a leading ':' means "use verbatim".
GRADLE_MODULE=":${MODULE_REL//\//:}"
IFS=' ' read -r -a TASK_ARR <<< "$TASK"
GRADLE_TASKS=()
for t in "${TASK_ARR[@]}"; do
  [ -n "$t" ] || continue
  case "$t" in
    :*) GRADLE_TASKS+=("$t") ;;
    *) GRADLE_TASKS+=("$GRADLE_MODULE:$t") ;;
  esac
done
if [ "${#GRADLE_TASKS[@]}" -eq 0 ]; then
  echo "TASK resolved to nothing" >&2
  exit 2
fi

echo "==> ./gradlew ${GRADLE_TASKS[*]} $RERUN"
"$VENDOR/gradlew" -p "$VENDOR" "${GRADLE_TASKS[@]}" $RERUN

# ---------------------------------------------------------------- 6. collect artefacts
OUT="$REPO/dist"
mkdir -p "$OUT"

WANTS_APK=0
for t in "${TASK_ARR[@]}"; do
  case "$t" in
    assemble*) WANTS_APK=1 ;;
  esac
done
if [ "$WANTS_APK" -eq 0 ]; then
  echo "==> no assemble* task: build verified, nothing to collect"
  exit 0
fi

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

# Checksums next to the artefacts, so a downloaded APK can be verified against the release.
# Linux runners have sha256sum; macOS has shasum. Prefer whichever exists.
if command -v sha256sum >/dev/null 2>&1; then
  ( cd "$OUT" && sha256sum ./*.apk > SHA256SUMS.txt )
else
  ( cd "$OUT" && shasum -a 256 ./*.apk > SHA256SUMS.txt )
fi
echo "==> dist/SHA256SUMS.txt"

if [ -f "$VENDOR/signingkey.jks" ]; then
  SIGN_STATE="signed with the key supplied via SIGNING_KEY_B64"
  SIGN_HINT="./scripts/verify-signature.sh --apk dist/$FIRST --keystore $VENDOR/signingkey.jks --storepass \"\$KEY_STORE_PASSWORD\" --alias \"\$ALIAS\""
else
  SIGN_STATE="debug-signed (no SIGNING_KEY_B64 given)"
  SIGN_HINT="./scripts/make-keystore.sh   # to produce a release that can be updated later"
fi
echo "==> artefact signature: $SIGN_STATE"

cat <<EOF

Next:
  ./scripts/check.sh                            # offline guards + secret scan
  adb install -r dist/$FIRST                    # a different signature requires uninstall first
  $SIGN_HINT
EOF
