#!/data/data/com.termux/files/usr/bin/bash
# Starts the app + tunnel. Safe to run again. "start.sh demo" = fake chats, no WhatsApp needed.
cd "$(dirname "$0")" || exit 1
# Every start first pulls the newest code from GitHub, then re-runs itself with the fresh files.
# (Turn off with AUTO_UPDATE=0 in .env.)
if [ -z "$WA_UPDATED" ] && [ -d .git ] && ! grep -q "^AUTO_UPDATE='\?0" .env 2>/dev/null; then
  [ -f update.sh ] && bash ./update.sh
  WA_UPDATED=1 exec bash ./start.sh "$@"
fi
[ -f .env ] || { echo "Run: bash install.sh first"; exit 1; }
set -a; . ./.env; set +a
BG=0
[ "$1" = "demo" ] && export DEMO=1
[ "$1" = "bg" ] && BG=1   # background mode (used by wa-menu.sh): never asks questions
termux-wake-lock 2>/dev/null
[ "$BG" = "0" ] && trap 'echo; echo "Stopping..."; bash ./stop.sh; exit 0' INT TERM   # Ctrl+C here = stop everything

mkdir -p data
bash ./stop.sh quiet      # stop any older copy of THIS folder first
rm -f data/stop.flag
echo $$ > data/pids       # remember our processes so stop.sh can find them
: > data/tunnel.log; rm -f data/public_url

( while [ ! -f data/stop.flag ]; do node app.mjs & echo $! > data/node.pid; wait $!; [ -f data/stop.flag ] && break; echo "app stopped, restarting in 3s..."; sleep 3; done ) &
echo $! >> data/pids
if [ "$TUNNEL_MODE" != "none" ]; then bash ./tunnel.sh & echo $! >> data/pids; fi
[ -z "$DEMO" ] && { bash ./watchdog.sh & echo $! >> data/pids; }   # self-healing: restarts a stuck app or a dead link

find_url() {
  if [ "$TUNNEL_MODE" = "named" ]; then echo "$PUBLIC_URL"; return; fi
  grep -oE 'url=https://[^ "]*ngrok[^ "]*|https://[a-z0-9-]+\.trycloudflare\.com' data/tunnel.log | grep -v '^https://api\.' | tail -1 | sed 's/^url=//'
}

URL=""
if [ "$TUNNEL_MODE" != "none" ]; then
  echo "wa-keypad version $(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package.json | head -1)"
  echo "Starting the web page and your link (up to 2.5 minutes)..."
  for i in $(seq 1 75); do
    URL="$(find_url)"; [ -n "$URL" ] && break
    sleep 2
  done
fi

if [ -n "$URL" ] && [ "$TUNNEL_MODE" != "named" ]; then
  # a new link needs a little time before it works: wait until the tunnel says "registered", then until the link answers
  echo "Link created. Waiting until it really works (up to 2 minutes)..."
  REG=0
  for i in $(seq 1 60); do
    URL2="$(find_url)"; [ -n "$URL2" ] && URL="$URL2"
    if tail -n 40 data/tunnel.log | grep -q 'Registered tunnel connection' ; then REG=1; break; fi
    sleep 2
  done
  if [ "$REG" = "0" ]; then
    echo; echo "!! The Cloudflare link was created but could NOT connect from this phone. Last messages:"
    grep -vE '^\s*$' data/tunnel.log | tail -n 8 | cut -c1-220
    echo "!! Keep Termux open: it keeps trying other ways. If a NEW LINK line appears below, use that one."
  fi
  if [ "$REG" = "1" ]; then
    # A new link name is not public for a while. If ANY phone/browser asks for it too early, the answer "does not exist"
    # is remembered for a long time and that device sees the link as dead (while the Cloud Phone still works).
    # So we ask Cloudflare's OWN name servers directly (they are never remembered) and print the link only when it exists.
    echo "Tunnel connected. Waiting until the new link is public (up to 5 minutes). DO NOT open the link before it is shown below."
    HOST="${URL#https://}"; PUB=0
    if command -v dig >/dev/null 2>&1; then
      NS="$(dig +short +time=4 +tries=1 NS trycloudflare.com 2>/dev/null | head -1)"
      for i in $(seq 1 60); do
        if [ -n "$NS" ] && [ -n "$(dig +short +time=4 +tries=1 @"$NS" A "$HOST" 2>/dev/null)$(dig +short +time=4 +tries=1 @"$NS" AAAA "$HOST" 2>/dev/null)" ]; then PUB=1; break; fi
        sleep 5
      done
      [ "$PUB" = "1" ] && { echo "The link is public now. Waiting 20 more seconds so it is spread everywhere..."; sleep 20; }
    else
      sleep 150
    fi
  fi
  c=""
  LASTC="$c"
fi
if [ -n "$URL" ]; then
  echo "$URL" > data/public_url; [ -n "$SMS_TO" ] && bash ./send-link.sh auto
  # permanent-link page: publish the current link so the fixed bookmark can find it
  [ -n "$LINK_TOPIC" ] && curl -s -m 15 -o /dev/null -d "$URL" "https://ntfy.sh/$LINK_TOPIC" && date +%s > data/last_publish
fi
show_final() {
if [ -n "$URL" ]; then
  echo
  echo "WhatsApp number of THIS copy: +${WA_NUM}     (folder: $(basename "$(pwd)"))"
  if [ "$NO_PIN" = "1" ]; then echo "(No PIN: the link itself is the key. Keep it private.)"; else
    echo "=============== YOUR LOGIN PIN ==============="
    echo "   ${APP_PASSPHRASE}      (type this on the keypad phone login page)"
  fi
  NOWT="$(date +%H:%M)"
  echo
  if grep -q '"registered":true' data/auth_info/creds.json 2>/dev/null; then echo "STEP 1  WhatsApp ........ LINKED (+${WA_NUM})"; else echo "STEP 1  WhatsApp ........ NOT LINKED YET (link it first: bash wa-menu.sh, choose 4)"; fi
  echo
  echo "STEP 2  TEMPORARY LINK (changes at every start, ready at $NOWT - open it now):"
  echo "        $URL"
  echo "        (if it says 'not found': close the tab, wait 5 minutes, open again)"
  if [ -n "$LINK_TOPIC" ] && [ -n "$GH_PAGES" ] && [ "$(curl -s -m 8 -o /dev/null -w '%{http_code}' "$GH_PAGES/go.html")" = "200" ]; then
    echo
    echo "STEP 3  PERMANENT LINK (never changes - bookmark THIS one on the Nokia):"
    echo "        $GH_PAGES/go.html#$LINK_TOPIC"
    echo "        Live from $NOWT. It always finds the newest temporary link. Keep it private (no PIN)."
    echo "        If it only says 'Finding your link...' on the Nokia, use this plain TEXT version instead (it shows the newest link as text):"
    echo "        https://ntfy.sh/$LINK_TOPIC/raw?poll=1&since=latest"
  fi
  echo
  echo "Stop: bash wa-menu.sh -> 2     Reset from scratch: bash wa-menu.sh -> 9     (or the Termux widget buttons)"
  [ "$NO_PIN" = "1" ] || { echo "ONE-PRESS LOGIN bookmark (no typing the PIN):"; echo "$URL/login?k=${APP_PASSPHRASE}"; echo "LOGIN PIN: ${APP_PASSPHRASE}"; }
  case "$URL" in *trycloudflare.com*) [ "$TUNNEL_MODE" = "ngrok" ] && echo "NOTE: ngrok failed, so this is a TEMPORARY link that changes each start. Run: bash diag.sh" ;; esac
elif [ "$TUNNEL_MODE" != "none" ]; then
  echo "No link yet. Last tunnel messages:"; tail -n 8 data/tunnel.log
  grep -qiE 'ERR_NGROK_105|ERR_NGROK_107|authentication failed' data/tunnel.log && echo ">> Your ngrok token looks wrong. Run: bash install.sh and paste it again."
  grep -qiE 'ERR_NGROK_121|too old|update' data/tunnel.log && echo ">> ngrok is out of date. Run: bash install.sh (it updates ngrok)."
  echo "Send me the output of: bash diag.sh"
fi
}
# First-time linking: the code is requested only when YOU are ready (a code lasts ~1 minute)
if [ "$BG" = "0" ] && [ -z "$DEMO" ] && ! grep -q '"registered":true' data/auth_info/creds.json 2>/dev/null; then
  bash ./pair.sh
fi
show_final   # LAST thing printed: your PIN and your link
echo "Keep this window open. Menu: bash wa-menu.sh   (PIN + link: option 5)"
wait
