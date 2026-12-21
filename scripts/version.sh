#!/usr/bin/env bash
# Derive the extension version from the module build file and check it against reality.
#
# versionName is not written anywhere in our build.gradle.kts: the upstream plugin computes
# it as "$libVersion.$versionCode" (gradle/build-logic/src/main/kotlin/ExtensionPlugin.kt:138-142)
# and names the artefact "aniyomi-<appIdSuffix>-v<versionName>" (:208). This script repeats
# that one formula locally so CI can refuse to publish a release whose tag disagrees with
# the module it just built.
#
# Usage:
#   ./scripts/version.sh                 # print versionName, exit 0
#   ./scripts/version.sh --check v16.23  # require the tag to match
#   ./scripts/version.sh --apk dist/x.apk --check v16.23
#
# --apk additionally verifies the versionName baked into the built APK, so the tag is
# checked against the artefact rather than against the source that ought to produce it.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_FILE="$REPO/src/ru/animelib/build.gradle.kts"

want_tag=""
apk=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check) want_tag="${2:-}"; shift 2 ;;
    --apk) apk="${2:-}"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [ ! -f "$BUILD_FILE" ]; then
  echo "module build file not found: $BUILD_FILE" >&2
  exit 1
fi

# Anchors are the exact assignment shapes; each must occur exactly once.
lib_version="$(sed -n 's/^[[:space:]]*libVersion[[:space:]]*=[[:space:]]*"\([0-9]*\)".*/\1/p' "$BUILD_FILE")"
version_code="$(sed -n 's/^[[:space:]]*versionCode[[:space:]]*=[[:space:]]*\([0-9]*\).*/\1/p' "$BUILD_FILE")"

if [ -z "$lib_version" ] || [ -z "$version_code" ]; then
  echo "cannot read libVersion / versionCode from $BUILD_FILE (assignment shape changed?)" >&2
  exit 1
fi
if [ "$(grep -c 'libVersion *= *"' "$BUILD_FILE")" != 1 ] || [ "$(grep -c 'versionCode *= *[0-9]' "$BUILD_FILE")" != 1 ]; then
  echo "expected exactly one libVersion and one versionCode assignment, anchors are ambiguous" >&2
  exit 1
fi

VERSION_NAME="$lib_version.$version_code"

if [ -n "$apk" ]; then
  if [ ! -f "$apk" ]; then
    echo "APK not found: $apk" >&2
    exit 1
  fi
  # Read versionName straight out of the built archive's AndroidManifest via aapt2 if
  # available; otherwise fall back to the artefact filename, which the plugin derives from
  # versionName itself (:208) — weaker, but still a real cross-check of the tag.
  AAPT=""
  for candidate in "${ANDROID_HOME:-$HOME/Library/Android/sdk}"/build-tools/*/aapt2; do
    [ -x "$candidate" ] && AAPT="$candidate" && break
  done
  if [ -n "$AAPT" ]; then
    # aapt2 emits: package: name='…' versionCode='23' versionName='16.23' …
    BADGING="$("$AAPT" dump badging "$apk" 2>/dev/null)"
    APK_VERSION="$(printf '%s\n' "$BADGING" | sed -n "s/^package: .*versionName='\([^']*\)'.*/\1/p" | head -1)"
    APK_CODE="$(printf '%s\n' "$BADGING" | sed -n "s/^package: .*versionCode='\([^']*\)'.*/\1/p" | head -1)"
    if [ -z "$APK_VERSION" ] || [ -z "$APK_CODE" ]; then
      echo "aapt2 could not read versionName/versionCode from $apk" >&2
      exit 1
    fi
    echo "apk versionName (aapt2): $APK_VERSION, versionCode: $APK_CODE" >&2
    if [ "$APK_CODE" != "$version_code" ]; then
      echo "MISMATCH: build file versionCode=$version_code, artefact versionCode=$APK_CODE" >&2
      exit 1
    fi
  else
    APK_VERSION="$(basename "$apk" | sed -n 's/^.*-v\([0-9][0-9.]*\)-\(debug\|release\)\.apk$/\1/p')"
    if [ -z "$APK_VERSION" ]; then
      echo "cannot parse versionName from artefact name $apk (and aapt2 not available)" >&2
      exit 1
    fi
    echo "apk versionName (from artefact filename, aapt2 unavailable): $APK_VERSION" >&2
  fi
  if [ "$APK_VERSION" != "$VERSION_NAME" ]; then
    echo "MISMATCH: build file says $VERSION_NAME, artefact says $APK_VERSION" >&2
    exit 1
  fi
fi

if [ -n "$want_tag" ]; then
  expected="v$VERSION_NAME"
  if [ "$want_tag" != "$expected" ]; then
    echo "MISMATCH: tag $want_tag does not match module version $expected" >&2
    exit 1
  fi
  echo "tag $want_tag matches module version $expected" >&2
fi

# stdout carries the version and nothing else, so V=$(./scripts/version.sh --check "$TAG")
# is safe as a shell assignment. Diagnostics go to stderr.
echo "$VERSION_NAME"
