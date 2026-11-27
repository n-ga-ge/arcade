#!/usr/bin/env bash
# Run a command with a display, starting one when there is none.
#
#   tools/ci/with-display.sh CMD [ARG...]
#
# Headless Firefox makes a WebGL2 context only when the machine has a display,
# and a CI container has none: the per-game test in Firefox then ends with
# "This browser cannot run the emulator: WebGL2". So this starts Xvfb, a display
# that exists in memory only, for the time the command runs, and stops it
# afterwards. With DISPLAY or WAYLAND_DISPLAY set (a desktop) the command runs
# as it is. Without Xvfb installed it runs as it is too, after saying so: the
# command's own failure then names what is missing.
#
# The exit code is the command's. XVFB_DISPLAY picks the display number
# (default 99; taken numbers are skipped).
set -u

if [ $# -eq 0 ]; then
  echo "usage: tools/ci/with-display.sh CMD [ARG...]" >&2
  exit 2
fi

if [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; then
  exec "$@"
fi
if ! command -v Xvfb >/dev/null 2>&1; then
  echo "with-display: no display and no Xvfb (apt-get install xvfb); running without one" >&2
  exec "$@"
fi

number=${XVFB_DISPLAY:-99}
server=
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if [ ! -e "/tmp/.X11-unix/X$number" ] && [ ! -e "/tmp/.X$number-lock" ]; then
    Xvfb ":$number" -screen 0 1280x1024x24 -nolisten tcp >/dev/null 2>&1 &
    server=$!
    # Up when its socket is there; gone when the number was taken after all.
    for _ in $(seq 100); do
      [ -e "/tmp/.X11-unix/X$number" ] && break
      kill -0 "$server" 2>/dev/null || break
      sleep 0.1
    done
    if [ -e "/tmp/.X11-unix/X$number" ] && kill -0 "$server" 2>/dev/null; then
      break
    fi
    kill "$server" 2>/dev/null
    server=
  fi
  number=$((number + 1))
done

if [ -z "$server" ]; then
  echo "with-display: Xvfb did not start; running without a display" >&2
  exec "$@"
fi

trap 'kill "$server" 2>/dev/null' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
DISPLAY=":$number" "$@"
exit $?
