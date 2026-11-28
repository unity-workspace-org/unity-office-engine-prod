#!/usr/bin/env bash
# Verify that the staged build carries the Office Engine product name.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PRODUCT_NAME="${PRODUCT_NAME:-Office Engine}"
INSTDIR="${INSTDIR:-$ROOT/docker/from-source/instdir}"

fail=0

echo "-- engine configure"
if [ -f "$ROOT/engine/config_host.mk" ]; then
  grep -E '^PRODUCTNAME=' "$ROOT/engine/config_host.mk" || true
  if grep -Fq "PRODUCTNAME=\"$PRODUCT_NAME\"" "$ROOT/engine/config_host.mk" ||
     grep -Fq "PRODUCTNAME=$PRODUCT_NAME" "$ROOT/engine/config_host.mk"; then
    echo "OK: configure PRODUCTNAME is $PRODUCT_NAME"
  else
    echo "WARN: PRODUCTNAME not found in engine/config_host.mk"
    fail=1
  fi
else
  echo "WARN: engine/config_host.mk not found (engine not configured)"
  fail=1
fi

echo "-- installed engine"
LIB="$INSTDIR/opt/collaboraoffice/program/libmergedlo.so"
if [ -f "$LIB" ]; then
  if strings "$LIB" | grep -Fq "$PRODUCT_NAME"; then
    echo "OK: $PRODUCT_NAME found in libmergedlo.so"
  else
    echo "WARN: $PRODUCT_NAME not found in libmergedlo.so"
    fail=1
  fi
elif [ -f "$INSTDIR/opt/collaboraoffice/program/soffice.bin" ]; then
  if strings "$INSTDIR/opt/collaboraoffice/program/soffice.bin" | grep -Fq "$PRODUCT_NAME"; then
    echo "OK: $PRODUCT_NAME found in soffice.bin"
  else
    echo "WARN: $PRODUCT_NAME not found in soffice.bin"
    fail=1
  fi
else
  echo "WARN: no installed engine binary under $INSTDIR"
  fail=1
fi

echo "-- core build id"
for rc in "$INSTDIR/opt/collaboraoffice/program/setuprc" \
          "$INSTDIR/opt/collaboraoffice/program/versionrc"; do
  if [ -f "$rc" ]; then
    if grep -q '^buildid=cc5614c' "$rc"; then
      echo "OK: $(basename "$rc") buildid is pinned"
    else
      echo "WARN: $(basename "$rc") buildid is not pinned"
      fail=1
    fi
  fi
done

echo "-- browser branding"
BRAND="$INSTDIR/usr/share/coolwsd/browser/dist/branding.js"
if [ -f "$BRAND" ]; then
  if grep -Fq "var brandProductName = unityRequestedProductName || '$PRODUCT_NAME';" "$BRAND" &&
     grep -Fq "unity_product_name" "$BRAND"; then
    echo "OK: browser branding resolves unity_product_name (fallback $PRODUCT_NAME)"
  else
    echo "WARN: browser branding does not resolve unity_product_name with fallback $PRODUCT_NAME"
    fail=1
  fi
else
  echo "WARN: browser branding.js missing"
  fail=1
fi

if [ "$fail" = "1" ]; then
  echo "Verification completed with warnings."
  exit 1
fi

echo "Verification passed."
