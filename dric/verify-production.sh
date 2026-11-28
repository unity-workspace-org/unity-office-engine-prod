#!/usr/bin/env bash
# Verify that a staged build used the production engine profile.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="$ROOT/engine/config_host.mk"

fail=0

echo "-- production profile"
if [ ! -f "$CONFIG" ]; then
  echo "WARN: engine/config_host.mk missing"
  exit 1
fi

if grep -q '^export ENABLE_DEBUG=TRUE' "$CONFIG"; then
  echo "WARN: ENABLE_DEBUG=TRUE (dev profile)"
  fail=1
else
  echo "OK: debug utilities disabled"
fi

if grep -q '^export MERGELIBS=YES' "$CONFIG"; then
  echo "OK: merged libraries enabled"
else
  echo "WARN: MERGELIBS is not YES"
  fail=1
fi

if grep -q '^export ENABLE_SYMBOLS' "$CONFIG"; then
  echo "WARN: symbol/debug settings present"
  fail=1
else
  echo "OK: no symbol build setting"
fi

if [ "$fail" = "1" ]; then
  echo "Production verification failed."
  exit 1
fi

echo "Production verification passed."
