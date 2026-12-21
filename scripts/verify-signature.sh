#!/usr/bin/env bash
# Verify that an APK is signed by a given keystore's certificate.
#
# Why this exists: "the SIGNING_KEY_B64 secret was present" is not proof that the artefact
# carries that key. The debug keystore AGP generates on a runner is per-machine, so its
# fingerprint cannot be compared to a constant either. The only honest check is to read the
# signer certificate out of the built APK and compare it with the certificate of the keystore
# that was fed into the build.
#
# Usage:
#   ./scripts/verify-signature.sh --apk dist/x.apk --keystore vendor/anime-extensions/signingkey.jks \
#       --storepass "$KEY_STORE_PASSWORD" [--alias animelib]
#
# Exit 0 and print the normalized SHA-256 fingerprint on stdout when the APK's signer
# certificate equals the keystore certificate. Non-zero otherwise, with the reason on stderr.
set -euo pipefail

APK=""
KEYSTORE=""
STOREPASS=""
ALIAS=""

while [ $# -gt 0 ]; do
  case "$1" in
    --apk) APK="${2:-}"; shift 2 ;;
    --keystore) KEYSTORE="${2:-}"; shift 2 ;;
    --storepass) STOREPASS="${2:-}"; shift 2 ;;
    --alias) ALIAS="${2:-}"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$APK" ] || [ -z "$KEYSTORE" ] || [ -z "$STOREPASS" ]; then
  echo "usage: $0 --apk <file> --keystore <file> --storepass <pw> [--alias <a>]" >&2
  exit 2
fi
[ -f "$APK" ] || { echo "apk not found: $APK" >&2; exit 1; }
[ -f "$KEYSTORE" ] || { echo "keystore not found: $KEYSTORE" >&2; exit 1; }

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"

APKSIGNER=""
for candidate in "$SDK"/build-tools/*/apksigner; do
  [ -x "$candidate" ] && APKSIGNER="$candidate" && break
done
KEYTOOL=""
for candidate in "${JAVA_HOME:-}/bin/keytool" "$HOME/jvm/jdk-25.0.5.1+2/Contents/Home/bin/keytool" "$(command -v keytool || true)"; do
  [ -n "$candidate" ] && [ -x "$candidate" ] && KEYTOOL="$candidate" && break
done

if [ -z "$APKSIGNER" ]; then
  echo "apksigner not found under $SDK/build-tools — cannot verify the artefact's signer" >&2
  exit 3
fi
if [ -z "$KEYTOOL" ]; then
  echo "keytool not found — set JAVA_HOME" >&2
  exit 3
fi

normalize() {
  printf '%s' "$1" | tr 'A-Z' 'a-z' | tr -d ': \t'
}

# Signer certificate of the built APK. apksigner prints, among other lines:
#   Signer #1 certificate SHA-256 digest: aa:bb:...
APK_FP="$("$APKSIGNER" verify --print-certs "$APK" 2>/dev/null | sed -n 's/^Signer #1 certificate SHA-256 digest: *//p' | head -1)"
if [ -z "$APK_FP" ]; then
  echo "apksigner reported no signer SHA-256 digest for $APK" >&2
  exit 1
fi

# Certificate of the keystore that was supplied to the build.
if [ -n "$ALIAS" ]; then
  KS_LIST="$("$KEYTOOL" -list -v -keystore "$KEYSTORE" -storepass "$STOREPASS" -alias "$ALIAS" 2>/dev/null || true)"
else
  KS_LIST="$("$KEYTOOL" -list -v -keystore "$KEYSTORE" -storepass "$STOREPASS" 2>/dev/null || true)"
fi
KS_FP="$(printf '%s\n' "$KS_LIST" | sed -n 's/^[[:space:]]*SHA256:[[:space:]]*//p' | head -1)"
if [ -z "$KS_FP" ]; then
  echo "keytool could not read a SHA-256 fingerprint from the keystore (wrong password or alias?)" >&2
  exit 1
fi

if [ "$(normalize "$APK_FP")" != "$(normalize "$KS_FP")" ]; then
  echo "SIGNER MISMATCH" >&2
  echo "  apk      : $APK_FP" >&2
  echo "  keystore : $KS_FP" >&2
  exit 1
fi

# stdout: the signer fingerprint exactly as apksigner reports it (lower-case hex, no
# separators — keytool's colon format differs, which is why comparison normalizes both).
printf '%s\n' "$APK_FP"
