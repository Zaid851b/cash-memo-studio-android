#!/usr/bin/env bash
set -euo pipefail

APK_PATH="${1:-}"
EXPECTED_PKG="${2:-io.github.zaid851b.cashmemostudio.staging}"
EXPECTED_TARGET_SDK="${3:-36}"

if [ -z "$APK_PATH" ] || [ ! -f "$APK_PATH" ]; then
  echo "Usage: $0 <path-to-apk> [expected-package-id] [expected-target-sdk]" >&2
  exit 1
fi

SDK_ROOT="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [ -z "$SDK_ROOT" ] || [ ! -d "$SDK_ROOT/build-tools" ]; then
  echo "ERROR: ANDROID_HOME / build-tools not found." >&2
  exit 1
fi

BT_DIR="$(find "$SDK_ROOT/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
APKSIGNER="$BT_DIR/apksigner"
AAPT2="$BT_DIR/aapt2"

echo "=== 1. File Size & SHA-256 ==="
ls -lh "$APK_PATH"
sha256sum "$APK_PATH"

echo "=== 2. APK Signature Verification (apksigner) ==="
"$APKSIGNER" verify --verbose --print-certs "$APK_PATH"

echo "=== 3. Package ID, Version & SDK Check (aapt2) ==="
BADGING="$("$AAPT2" dump badging "$APK_PATH")"
echo "$BADGING" | grep -E "^(package:|sdkVersion:|targetSdkVersion:|application-label:|uses-permission:)" || true

ACTUAL_PKG="$(echo "$BADGING" | sed -n "s/^package: name='\([^']*\)'.*/\1/p" | head -n 1)"
ACTUAL_TARGET="$(echo "$BADGING" | sed -n "s/^targetSdkVersion:'\([^']*\)'.*/\1/p" | head -n 1)"

if [ "$ACTUAL_PKG" != "$EXPECTED_PKG" ]; then
  echo "ERROR: Package ID mismatch! Expected '$EXPECTED_PKG', got '$ACTUAL_PKG'" >&2
  exit 1
fi
if [ "$ACTUAL_TARGET" != "$EXPECTED_TARGET_SDK" ]; then
  echo "ERROR: targetSdkVersion mismatch! Expected '$EXPECTED_TARGET_SDK', got '$ACTUAL_TARGET'" >&2
  exit 1
fi

echo "OK: Verified $ACTUAL_PKG (targetSdkVersion=$ACTUAL_TARGET)"
