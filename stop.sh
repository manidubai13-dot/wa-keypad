#!/data/data/com.termux/files/usr/bin/bash
# Stops the app and tunnel of THIS folder only (a second copy keeps running).
# "stop.sh quiet" = no messages (used by start.sh).
cd "$(dirname "$0")" || exit 1
D="$(pwd)"
set -a; . ./.env 2>/dev/null; set +a
P="${PORT:-3000}"
mkdir -p data
touch data/stop.flag     # FIRST: tells every keep-alive loop "do not restart anything"
ours() { tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null | grep -qE "start\.sh|tunnel\.sh|watchdog\.sh"; }
if [ -f data/pids ]; then
  for p in $(cat data/pids); do
    [ "$p" = "$$" ] || [ "$p" = "$PPID" ] && continue
    ours "$p" && kill "$p" 2>/dev/null
  done
  rm -f data/pids
fi
# the app itself (pid file first, then search by folder)
if [ -f data/node.pid ]; then kill "$(cat data/node.pid)" 2>/dev/null; rm -f data/node.pid; fi
for p in $(pgrep -f "[n]ode app.mjs" 2>/dev/null); do
  [ "$(readlink "/proc/$p/cwd" 2>/dev/null)" = "$D" ] && kill "$p" 2>/dev/null
done
# the tunnel
pkill -f "[n]grok http 127.0.0.1:$P( |$)" 2>/dev/null
pkill -f "[c]loudflared tunnel --url http://127.0.0.1:$P( |$)" 2>/dev/null
[ -n "$CF_TOKEN" ] && pkill -f "[c]loudflared.*$CF_TOKEN" 2>/dev/null
# wait up to 6 seconds, then force-kill anything left
for i in 1 2 3 4 5 6; do bash ./isup.sh || break; sleep 1; done
if bash ./isup.sh; then
  for p in $(pgrep -f "[n]ode app.mjs" 2>/dev/null); do [ "$(readlink "/proc/$p/cwd" 2>/dev/null)" = "$D" ] && kill -9 "$p" 2>/dev/null; done
  sleep 1
fi
if bash ./isup.sh; then
  [ "$1" = "quiet" ] || echo "WARNING: the app is still running. Close Termux completely (notification > Exit) and open it again."
  exit 1
fi
[ "$1" = "quiet" ] || echo "Stopped. (It will not restart until you start it yourself.)"
exit 0
