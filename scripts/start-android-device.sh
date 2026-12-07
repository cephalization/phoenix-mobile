#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "${ROOT_DIR}/scripts/android-env.sh"

if [[ $# -gt 1 ]]; then
  printf 'Usage: %s [device-serial]\n' "$0" >&2
  exit 1
fi

DEVICE_SERIAL="${1:-$(adb devices | awk '$2 == "device" { print $1; exit }')}"
if [[ -z "${DEVICE_SERIAL}" ]]; then
  printf 'No authorized Android device is available. Unlock the phone and allow USB debugging.\n' >&2
  adb devices -l
  exit 1
fi

printf 'Forwarding the phone\x27s localhost:8081 to Metro over USB...\n'
adb -s "${DEVICE_SERIAL}" reverse tcp:8081 tcp:8081

cd "${ROOT_DIR}"

# The development build opens to its launcher, which does not know about the
# USB reverse. Once Metro answers, open the app straight onto it.
SCHEME="exp+$(node -p "require('./app.json').expo.slug")"
(
  for _ in $(seq 1 60); do
    if curl -fs http://localhost:8081/status >/dev/null 2>&1; then
      adb -s "${DEVICE_SERIAL}" shell am start -a android.intent.action.VIEW \
        -d "${SCHEME}://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081" >/dev/null 2>&1 || true
      break
    fi
    sleep 1
  done
) &

printf 'Phoenix Mobile opens on the phone once Metro is ready.\n'
printf 'If it shows the development launcher instead, enter http://localhost:8081 and tap Connect.\n\n'
vp exec expo start --dev-client --localhost
