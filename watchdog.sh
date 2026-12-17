#!/data/data/com.termux/files/usr/bin/bash
# Self-healing loop (started by start.sh, do not run by hand). Every 45 seconds it checks:
#   1) the app answers locally            -> if not 6 times in a row, restart the app
#   2) the public link says "tunnel dead" -> if 6 times in a row WHILE the internet works, restart the tunnel
#      (if THIS phone simply cannot reach its own link, that proves nothing, so it never restarts for that)
# For the first 3 minutes after start it only watches (a new link needs time to come alive).
#   3) the link changed (quick link)      -> remember it, publish it to the permanent-link page, text it if SMS is set
# It never restarts anything just because the internet is off (that would only make things worse).
cd "$(dirname "$0")" || exit 1
D="$(pwd)"
set -a; . ./.env 2>/dev/null; set +a
P="${PORT:-3000}"; LOG=data/watchdog.log
log() { echo "$(date '+%F %T') $*" >> "$LOG"; [ "$(wc -l < "$LOG" 2>/dev/null || echo 0)" -gt 300 ] && { tail -n 150 "$LOG" > "$LOG.t"; mv "$LOG.t" "$LOG"; }; }
net_ok() { curl -s -m 8 -o /dev/null https://www.cloudflare.com/cdn-cgi/trace || curl -s -m 8 -o /dev/null http://connectivitycheck.gstatic.com/generate_204; }
latest_url() {
  case "$TUNNEL_MODE" in
    named) echo "$PUBLIC_URL" ;;
    *) grep -oE 'url=https://[^ "]*ngrok[^ "]*|https://[a-z0-9-]+\.trycloudflare\.com' data/tunnel.log 2>/dev/null | grep -v '^https://api\.' | tail -1 | sed 's/^url=//' ;;
  esac
}
publish() { # permanent-link page reads this message
  [ -n "$LINK_TOPIC" ] && [ -n "$1" ] && curl -s -m 15 -o /dev/null -d "$1" "https://ntfy.sh/$LINK_TOPIC" && echo "$(date +%s)" > data/last_publish
}
kill_tunnel() {
  pkill -f "[n]grok http 127.0.0.1:$P( |$)" 2>/dev/null
  pkill -f "[c]loudflared tunnel --url http://127.0.0.1:$P( |$)" 2>/dev/null
  [ -n "$CF_TOKEN" ] && pkill -f "[c]loudflared.*$CF_TOKEN" 2>/dev/null
}
appbad=0; tunbad=0; wasoff=0; T0=$(date +%s)
log "watchdog started (mode ${TUNNEL_MODE:-quick}, port $P)"
while [ ! -f data/stop.flag ]; do
  for _ in 1 2 3 4 5 6 7 8 9; do sleep "${WD_TICK:-5}"; [ -f data/stop.flag ] && exit 0; done
  # 1) the app itself
  # any real HTTP answer (200/302/401...) means the app is alive; only "no answer" (000) or a server error counts as bad
  ac="$(curl -s -m 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$P/login")"
  case "$ac" in 000|5??) appbad=$((appbad+1)) ;; *) appbad=0 ;; esac
  GRACE=0; [ $(( $(date +%s) - T0 )) -lt 180 ] && GRACE=1
  if [ "$appbad" -ge 6 ] && [ "$GRACE" = "0" ]; then
    log "app not answering 6 times (HTTP $ac): restarting it"
    [ -f data/node.pid ] && kill "$(cat data/node.pid)" 2>/dev/null
    sleep 3
    for p in $(pgrep -f "[n]ode app.mjs" 2>/dev/null); do [ "$(readlink "/proc/$p/cwd" 2>/dev/null)" = "$D" ] && kill -9 "$p" 2>/dev/null; done
    appbad=0
  fi
  # 2) internet + public link
  if net_ok; then
    [ "$wasoff" = "1" ] && { log "internet is back"; wasoff=0; }
    U="$(latest_url)"
    if [ -n "$U" ]; then
      if [ "$U" != "$(cat data/public_url 2>/dev/null)" ]; then
        echo "$U" > data/public_url; log "link is now $U"; publish "$U"
        [ $(( $(date +%s) - T0 )) -gt 60 ] && { echo; echo "######## NEW LINK (the old one stopped): $U ########"; }
        [ -n "$SMS_TO" ] && bash ./send-link.sh auto >/dev/null 2>&1
      fi
      # v4.9: the public link is NEVER probed from this phone (a lookup made before the name exists gets cached as
      # "not found" by the phone/provider and makes a good link look dead). cloudflared + tunnel.sh restart themselves.
      # keep the permanent-link page fresh (messages live ~12 hours on the relay)
      NOW="$(date +%s)"; LP="$(cat data/last_publish 2>/dev/null || echo 0)"
      [ $((NOW - LP)) -gt 1800 ] && publish "$U"
    fi
  else
    [ "$wasoff" = "0" ] && log "internet is OFF on this phone (nothing to restart, waiting)"; wasoff=1; tunbad=0
  fi
done
