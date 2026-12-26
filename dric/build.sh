#!/usr/bin/env bash
# Build the Unity Office engine image from the Collabora Online monorepo.
#
# This script must run on a native Linux x86_64 builder. The production image
# is linux/amd64; building it on macOS/arm64 under QEMU is not supported for
# anything beyond a smoke test.
#
# Usage:
#   ./dric/build.sh                # engine + online + image
#   SKIP_ENGINE=1 ./dric/build.sh  # reuse engine/instdir
#   SKIP_ONLINE=1 ./dric/build.sh  # reuse the online build tree
#   SKIP_IMAGE=1 ./dric/build.sh   # stage only, no docker build
#   PUSH_IMAGE=1 ./dric/build.sh   # build and push to GHCR
#
# Environment:
#   PRODUCT_NAME  default "Office Engine"
#   DISTRO        engine distro config, default "CPLinux-LOKit"
#   BUILD_ID      core build id, default cc5614c67e8de6450d98a0e125814305df650b
#   JOBS          parallel make jobs, default nproc
#   IMAGE_REPO    default ghcr.io/unity-workspace-org/uoffice-engine
#   IMAGE_TAG     default dev
#   INSTDIR       staging root, default docker/from-source/instdir

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PRODUCT_NAME="${PRODUCT_NAME:-Office Engine}"
DISTRO="${DISTRO:-CPLinux-LOKit}"
JOBS="${JOBS:-$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN)}"
IMAGE_REPO="${IMAGE_REPO:-ghcr.io/unity-workspace-org/uoffice-engine}"
IMAGE_TAG="${IMAGE_TAG:-dev}"
INSTDIR="${INSTDIR:-$ROOT/docker/from-source/instdir}"
SKIP_ENGINE="${SKIP_ENGINE:-0}"
SKIP_ONLINE="${SKIP_ONLINE:-0}"
SKIP_STAGE="${SKIP_STAGE:-0}"
SKIP_IMAGE="${SKIP_IMAGE:-0}"
PUSH_IMAGE="${PUSH_IMAGE:-0}"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

note() {
  echo "==> $*"
}

if [ "$(uname -s)" != "Linux" ] || [ "$(uname -m)" != "x86_64" ]; then
  fail "this build requires native Linux x86_64 (found $(uname -s)/$(uname -m)).
Use a Linux builder/CI runner with Docker. Do not build the production image
on macOS/arm64: the amd64 emulation is far too slow and the result is not a
validated production build."
fi

for cmd in git make autoconf automake libtoolize pkg-config python3 node npm docker; do
  command -v "$cmd" >/dev/null 2>&1 || fail "missing build dependency: $cmd"
done

[ -x "$ROOT/engine/autogen.sh" ] || fail "engine/ is not checked out. Run 'git sparse-checkout disable' or clone the full repo."
[ -x "$ROOT/autogen.sh" ] || fail "online source is not checked out (autogen.sh missing)."

export DOCKER_BUILDKIT=1
if command -v ccache >/dev/null 2>&1; then
  export CCACHE_DIR="${CCACHE_DIR:-$ROOT/.ccache}"
  export CCACHE_BASEDIR="$ROOT"
  export CCACHE_NOHASHDIR=1
  note "ccache enabled at $CCACHE_DIR"
fi

if [ "$SKIP_ENGINE" != "1" ]; then
  note "building engine ($DISTRO) with product name: $PRODUCT_NAME"
  cd "$ROOT/engine"
  # LibreOffice's top-level Makefile re-invokes gbuild with its own
  # PARALLELISM (default: nproc), so "make -j$JOBS" alone does not cap the
  # engine compile. Pass the limit into configure as well; otherwise a low-RAM
  # builder runs one g++ per CPU and gets OOM-killed.
  ./autogen.sh \
    --with-distro="$DISTRO" \
    --with-product-name="$PRODUCT_NAME" \
    --with-parallelism="$JOBS" \
    --disable-epm \
    --without-package-format \
    --disable-symbols
  make -j"$JOBS"
  cd "$ROOT"
else
  note "SKIP_ENGINE=1 - reusing engine/instdir"
  [ -d "$ROOT/engine/instdir" ] || fail "engine/instdir missing; run without SKIP_ENGINE=1 first"
fi

# The web portal is built against the upstream core hash. Keep that hash stable
# even though the Git history is a clean Unity import.
# The 38-character core build id yields the 10-character shell hash
# cc5614c67e used by the Unity web image.
BUILD_ID="${BUILD_ID:-cc5614c67e8de6450d98a0e125814305df650b}"
for rc in "$ROOT/engine/instdir/program/setuprc" "$ROOT/engine/instdir/program/versionrc"; do
  if [ -f "$rc" ]; then
    note "setting core buildid in $(basename "$rc")"
    sed -i "s/^buildid=.*/buildid=$BUILD_ID/" "$rc"
  fi
done

if [ "$SKIP_ONLINE" != "1" ]; then
  note "building coolwsd and browser client"
  cd "$ROOT"
  ./autogen.sh
  ./configure \
    --prefix=/usr \
    --sysconfdir=/etc \
    --localstatedir=/var \
    --disable-tests \
    --with-lokit-path="$ROOT/engine/include" \
    --with-lo-path=/opt/collaboraoffice
  make -j"$JOBS"
else
  note "SKIP_ONLINE=1 - reusing the existing online build tree"
fi

if [ "$SKIP_STAGE" != "1" ]; then
  note "staging into $INSTDIR"
  rm -rf "$INSTDIR"
  mkdir -p "$INSTDIR/opt"
  cp -a "$ROOT/engine/instdir" "$INSTDIR/opt/collaboraoffice"
  cd "$ROOT"
  make install DESTDIR="$INSTDIR"

  DIST="$INSTDIR/usr/share/coolwsd/browser/dist"
  [ -d "$DIST" ] || fail "browser dist not found at $DIST"

  note "installing Office Engine branding"
  cp "$ROOT/dric/branding/branding.js" "$DIST/branding.js"
  cp "$ROOT/dric/branding/branding.css" "$DIST/branding.css"
  mkdir -p "$DIST/branding-assets"
  cp "$ROOT/dric/branding/branding-assets/cool-branded.html" "$DIST/branding-assets/cool-branded.html"
  cp "$ROOT/dric/branding/branding-assets/recovery.js" "$DIST/branding-assets/recovery.js"
  cp "$ROOT/dric/branding/branding-assets/editor-access-gate-v2.js" "$DIST/branding-assets/editor-access-gate-v2.js"
  cp "$ROOT/dric/branding/branding-assets/owner-trash-direct-v2.js" "$DIST/branding-assets/owner-trash-direct-v2.js"
  if [ -f "$ROOT/dric/branding/branding-assets/image-manipulator.js" ]; then
    cp "$ROOT/dric/branding/branding-assets/image-manipulator.js" "$DIST/branding-assets/image-manipulator.js"
  fi

  note "wiring branding into cool.html"
  python3 - "$DIST/cool.html" <<'PY'
import sys
from pathlib import Path
cool = Path(sys.argv[1])
s = cool.read_text()
css = '<!--%BRANDING_CSS%-->'
js = '<!--%BRANDING_JS%-->'
if css not in s or js not in s:
    raise SystemExit('branding placeholders missing from cool.html')
recovery = '<script src="%SERVICE_ROOT%/browser/%VERSION%/branding-assets/recovery.js?v=20261223-singlemodal1"></script>'
owner_trash = '<script src="%SERVICE_ROOT%/browser/%VERSION%/branding-assets/owner-trash-direct-v2.js?v=20261225-requestaccess1"></script>'
s = s.replace(css, '<link rel="stylesheet" href="%SERVICE_ROOT%/browser/%VERSION%/branding.css?v=20261130-icons3" />')
s = s.replace(js, recovery + '<script src="%SERVICE_ROOT%/browser/%VERSION%/branding.js?v=20261223-sparkline1"></script>' + owner_trash)
cool.write_text(s)
PY
  mkdir -p "$DIST/images" "$DIST/branding-assets/images"
  cp -a "$ROOT/dric/branding/images/." "$DIST/images/"
  cp -a "$ROOT/dric/branding/images/." "$DIST/branding-assets/images/"
  if [ -f "$ROOT/dric/branding/favicon.ico" ]; then
    cp "$ROOT/dric/branding/favicon.ico" "$DIST/favicon.ico"
    cp "$ROOT/dric/branding/favicon.ico" "$INSTDIR/usr/share/coolwsd/favicon.ico"
  fi

  note "installing Khmer fonts and font fallback"
  FONT_DIR="$INSTDIR/opt/collaboraoffice/share/fonts/truetype"
  mkdir -p "$FONT_DIR"
  # fonts/ is the general, brand-independent font source. It holds both the
  # Khmer Digital fallback set and the 37-font Khmer pack, so every image has
  # them without depending on the WOPI fonts volume.
  cp "$ROOT"/fonts/*.ttf "$ROOT"/fonts/*.ttc "$FONT_DIR/"
  cp "$ROOT/fonts/fc_local.conf" "$FONT_DIR/fc_local.conf"
  mkdir -p "$INSTDIR/etc/fonts/conf.d"
  cp "$ROOT/fonts/99-unity-office-khmer.conf" "$INSTDIR/etc/fonts/conf.d/"

  # Remove unused Latin/English families inherited from the base image. Khmer
  # fonts are never listed here. Keep the list source-controlled so every
  # build produces the same pruned set.
  note "pruning unused Latin fonts"
  PRUNE_LIST="$ROOT/dric/fonts-prune-latin.txt"
  if [ -f "$PRUNE_LIST" ]; then
    while IFS= read -r font; do
      case "$font" in
        ''|'#'*) continue ;;
      esac
      rm -f "$FONT_DIR/$font"
    done < "$PRUNE_LIST"
    # Drop stale fontconfig caches so the jail rescans the pruned directory.
    rm -f "$INSTDIR"/var/cache/fontconfig/*.cache-* 2>/dev/null || true
  fi

  note "installing runtime coolwsd config"
  install -D "$ROOT/dric/coolwsd/coolwsd.xml" "$INSTDIR/etc/coolwsd/coolwsd.xml"
  install -D "$ROOT/dric/coolwsd/coolkitconfig.xcu" "$INSTDIR/etc/coolwsd/coolkitconfig.xcu"

  note "verifying product name"
  "$ROOT/dric/verify.sh"
else
  note "SKIP_STAGE=1 - reusing $INSTDIR"
fi

if [ "$SKIP_IMAGE" != "1" ]; then
  HOST_OS="Ubuntu"
  if command -v lsb_release >/dev/null 2>&1; then
    HOST_OS="$(lsb_release -si)"
  elif [ -f /etc/os-release ]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    case "${ID:-}" in
      ubuntu) HOST_OS="Ubuntu" ;;
      debian) HOST_OS="Debian" ;;
      fedora) HOST_OS="Fedora" ;;
      arch) HOST_OS="ArchLinux" ;;
      opensuse*|sles) HOST_OS="openSUSE" ;;
    esac
  fi
  DOCKERFILE="$ROOT/docker/from-source/$HOST_OS"
  [ -f "$DOCKERFILE" ] || fail "no from-source Dockerfile for host $HOST_OS"
  [ -d "$INSTDIR" ] || fail "staging dir missing: $INSTDIR"

  note "building image $IMAGE_REPO:$IMAGE_TAG (linux/amd64, $HOST_OS)"
  docker build \
    --platform linux/amd64 \
    -f "$DOCKERFILE" \
    -t "$IMAGE_REPO:$IMAGE_TAG" \
    "$ROOT/docker/from-source"

  if [ "$PUSH_IMAGE" = "1" ]; then
    note "pushing $IMAGE_REPO:$IMAGE_TAG"
    docker push "$IMAGE_REPO:$IMAGE_TAG"
  fi
fi

note "done"
echo "Product:  $PRODUCT_NAME"
echo "Image:    ${IMAGE_REPO}:${IMAGE_TAG}"
echo "Staging:  $INSTDIR"
