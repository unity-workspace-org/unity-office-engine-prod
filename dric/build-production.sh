#!/usr/bin/env bash
# Build the production Unity Office engine image.
#
# Runs the full CP Linux LOKit profile: translations, merged libraries, no
# debug utilities. Use dric/build.sh with DISTRO=CPLinux-LOKit-Dev only for
# validation builds.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE_TAG="${IMAGE_TAG:-$(git -C "$ROOT" rev-parse --short=8 HEAD)}"

export PRODUCT_NAME="${PRODUCT_NAME:-Office Engine}"
export DISTRO="CPLinux-LOKit"
export IMAGE_REPO="${IMAGE_REPO:-ghcr.io/unity-workspace-org/uoffice-engine}"
export IMAGE_TAG
export PUSH_IMAGE="${PUSH_IMAGE:-1}"
export JOBS="${JOBS:-$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN)}"

note() {
  echo "==> $*"
}

note "production profile: $DISTRO"
note "image: $IMAGE_REPO:$IMAGE_TAG"
"$ROOT/dric/build.sh"
"$ROOT/dric/verify-production.sh"
note "production image ready: $IMAGE_REPO:$IMAGE_TAG"
