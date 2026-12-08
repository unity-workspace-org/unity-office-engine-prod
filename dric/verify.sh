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
# Split builds keep the product name in configure/version metadata rather than
# in soffice.bin (a tiny loader) or libmergedlo.so (absent unless merged-libs
# are enabled). Treat the binary search as informational; the configure check
# above is authoritative.
found_product=0
for candidate in libmergedlo.so libsofficeapp.so soffice.bin; do
  candidate="$INSTDIR/opt/collaboraoffice/program/$candidate"
  if [ -f "$candidate" ] && strings "$candidate" | grep -Fq "$PRODUCT_NAME"; then
    echo "OK: $PRODUCT_NAME found in $(basename "$candidate")"
    found_product=1
    break
  fi
done
if [ "$found_product" = "0" ]; then
  if [ -f "$INSTDIR/opt/collaboraoffice/program/soffice.bin" ]; then
    echo "INFO: $PRODUCT_NAME is configured but not embedded in split binaries"
  else
    echo "WARN: no installed engine binary under $INSTDIR"
    fail=1
  fi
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

echo "-- runtime config"
COOLWSD_XML="$INSTDIR/etc/coolwsd/coolwsd.xml"
COOLKIT_XCU="$INSTDIR/etc/coolwsd/coolkitconfig.xcu"
FONT_DIR="$INSTDIR/opt/collaboraoffice/share/fonts/truetype"
FC_LOCAL="$FONT_DIR/fc_local.conf"
KHCONF="$INSTDIR/etc/fonts/conf.d/99-unity-office-khmer.conf"
for f in "$COOLWSD_XML" "$COOLKIT_XCU" "$FC_LOCAL" "$KHCONF"; do
  if [ -f "$f" ]; then
    echo "OK: $(basename "$f") present"
  else
    echo "WARN: $(basename "$f") missing"
    fail=1
  fi
done
if [ -f "$COOLWSD_XML" ] && grep -Fq 'style-src' "$COOLWSD_XML"; then
  echo "OK: custom CSP present"
else
  echo "WARN: custom CSP missing from coolwsd.xml"
  fail=1
fi
if [ -f "$COOLKIT_XCU" ] && grep -Fq 'Khmer Digital' "$COOLKIT_XCU"; then
  echo "OK: Khmer default fonts present"
else
  echo "WARN: Khmer default fonts missing from coolkitconfig.xcu"
  fail=1
fi
if [ -f "$KHCONF" ] && grep -Fq 'Caveat' "$KHCONF"; then
  echo "OK: Khmer/Latin fallback aliases present"
else
  echo "WARN: fallback aliases missing"
  fail=1
fi

echo "-- Khmer fonts (engine fallback set)"
for font in Battambang-Regular.ttf KantumruyPro.ttf Moul-Regular.ttf \
            Siemreap.ttf KhmerOSMuolLight.ttf KhmerOSSiemreap.ttf \
            "Khmer MN.ttc" "Khmer Sangam MN.ttf" TacteingA.ttf; do
  if [ -f "$FONT_DIR/$font" ]; then
    echo "OK: $font"
  else
    echo "WARN: missing $font"
    fail=1
  fi
done

# The source-controlled Khmer pack must be baked into every image so a fresh
# cluster does not depend on the WOPI fonts volume.
echo "-- Khmer font pack"
KHMER_PACK="KantumruyProItalic-Bold-Italic.ttf Kh-Battambang.ttf Kh-Bokor.ttf \
Kh-Dangrek.ttf Kh-Fasthand.ttf Kh-Koulen.ttf Kh-KoulenL.ttf Kh-Metal-Chrieng.ttf \
Kh-Muol-Pali.ttf Kh-Muol.ttf Kh-Siemreap.ttf KhMPSFasthand.ttf KhmM1.ttf KhmM2.ttf \
Khmer.ttf KhmerAngkulileka.ttf KhmerArrow.ttf KhmerChantha.ttf KhmerChrieng1.ttf \
KhmerDottedExtend.ttf KhmerEng.ttf KhmerKampongtrach.ttf KhmerKampot.ttf KhmerKep.ttf \
KhmerKolab.ttf KhmerMEF1.ttf KhmerMEF2.ttf KhmerMondulkiri-s.ttf \
KhmerMondulkiri-sSemibold.ttf KhmerMondulkiri-sxdict.ttf KhmerMondulkiri-sxhigh.ttf \
KhmerMuol.ttf KhmerOSfreehand.ttf Khmer_CLP_A1.ttf Khmer_CLP_E1.ttf \
Khmer_Element.ttf Khmer_Khao_I_Dang.ttf"
pack_missing=0
for font in $KHMER_PACK; do
  if [ ! -f "$FONT_DIR/$font" ]; then
    echo "WARN: missing $font"
    fail=1
    pack_missing=1
  fi
done
if [ "$pack_missing" -eq 0 ]; then
  echo "OK: all 37 Khmer pack fonts present"
fi

echo "-- pruned Latin fonts"
PRUNE_LIST="$ROOT/dric/fonts-prune-latin.txt"
if [ -f "$PRUNE_LIST" ]; then
  prune_present=0
  while IFS= read -r font; do
    case "$font" in
      ''|'#'*) continue ;;
    esac
    if [ -e "$FONT_DIR/$font" ]; then
      echo "WARN: pruned font still present: $font"
      fail=1
      prune_present=1
    fi
  done < "$PRUNE_LIST"
  if [ "$prune_present" -eq 0 ]; then
    echo "OK: Latin prune list applied"
  fi
fi

echo "-- branding parity"
if [ -f "$BRAND" ]; then
  for marker in 'window.webserver' 'FONT_ALIASES' 'installShapeClipboardFix' 'installPasteImageDownscale' 'installInsertGraphicDownscale'; do
    if grep -Fq "$marker" "$BRAND"; then
      echo "OK: $marker"
    else
      echo "WARN: $marker missing from branding.js"
      fail=1
    fi
  done
fi
if [ -f "$INSTDIR/usr/share/coolwsd/browser/dist/images/unity-icon.svg" ]; then
  echo "OK: unity-icon.svg present"
else
  echo "WARN: unity-icon.svg missing"
  fail=1
fi
if [ -f "$INSTDIR/usr/share/coolwsd/browser/dist/branding-assets/cool-branded.html" ]; then
  echo "OK: branding-assets/cool-branded.html present"
else
  echo "WARN: branding-assets/cool-branded.html missing"
  fail=1
fi
if grep -Fq 'branding.css' "$INSTDIR/usr/share/coolwsd/browser/dist/cool.html" &&
   grep -Fq 'branding.js' "$INSTDIR/usr/share/coolwsd/browser/dist/cool.html"; then
  echo "OK: branding wired into cool.html"
else
  echo "WARN: branding not wired into cool.html"
  fail=1
fi
if grep -Fq '/browser/cc5614c67e/branding.js' "$INSTDIR/usr/share/coolwsd/browser/dist/branding-assets/cool-branded.html" 2>/dev/null &&
   ! grep -Fq 'branding-202611' "$INSTDIR/usr/share/coolwsd/browser/dist/branding-assets/cool-branded.html" 2>/dev/null &&
   ! grep -Fq '%BROWSER_VIEWPORT%' "$INSTDIR/usr/share/coolwsd/browser/dist/branding-assets/cool-branded.html" 2>/dev/null; then
  echo "OK: cool-branded.html uses source branding and is fully substituted"
else
  echo "WARN: cool-branded.html is stale or still contains template placeholders"
  fail=1
fi
if grep -Fq '<base href="/browser/cc5614c67e/"' "$INSTDIR/usr/share/coolwsd/browser/dist/branding-assets/cool-branded.html" 2>/dev/null; then
  echo "OK: cool-branded.html has the engine base URL"
else
  echo "WARN: cool-branded.html is missing its base URL"
  fail=1
fi
if grep -Fq 'Failed to establish socket connection' "$INSTDIR/usr/share/coolwsd/browser/dist/branding.js" 2>/dev/null; then
  echo "WARN: socket-error redirect still present in branding.js"
  fail=1
else
  echo "OK: socket-error redirect removed"
fi

if [ "$fail" = "1" ]; then
  echo "Verification completed with warnings."
  exit 1
fi

echo "Verification passed."
