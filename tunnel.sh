#!/data/data/com.termux/files/usr/bin/bash
# Keeps the public link alive. Started by start.sh (do not run by hand).
cd "$(dirname "$0")" || exit 1
set -a; . ./.env; set +a
P="${PORT:-3000}"; LOG=data/tunnel.log

# Try ngrok once: returns 0 if the tunnel came up (and later died), 1 if it never came up.
ngrok_try() {
  L0=$(wc -l < "$LOG")
  # FIXED link: a free ngrok account has ONE static domain, but ngrok only uses it if told to (--url / --domain)
  DOM=""
  if [ -n "$NGROK_DOMAIN" ]; then
    if ngrok http --help 2>&1 | grep -q -- '--url'; then DOM="--url=$NGROK_DOMAIN"; else DOM="--domain=$NGROK_DOMAIN"; fi
  fi
  NGROK_AUTHTOKEN="$NGROK_TOKEN" $1 ngrok http "127.0.0.1:$P" $DOM --log=stdout --log-format=logfmt >> "$LOG" 2>&1 &
  NP=$!
  for i in $(seq 1 20); do
    if tail -n +$((L0 + 1)) "$LOG" | grep -q 'started tunnel'; then wait $NP; return 0; fi
    kill -0 $NP 2>/dev/null || return 1
    sleep 2
  done
  kill $NP 2>/dev/null; pkill -f "[n]grok http" 2>/dev/null
  return 1
}
# Plain Cloudflare quick link, exactly one tunnel (every restart makes a NEW link name, so we do not restart often).
quick() { cloudflared tunnel --url "http://127.0.0.1:$P" --protocol http2 --no-autoupdate >> "$LOG" 2>&1; }

case "$TUNNEL_MODE" in
  ngrok)
    while [ ! -f data/stop.flag ]; do
      if ngrok_try "" || ngrok_try "termux-chroot"; then sleep 5; continue; fi
      echo "[tunnel] ngrok did not start - using a temporary Cloudflare link instead" >> "$LOG"
      command -v cloudflared >/dev/null 2>&1 && quick
      sleep 10
    done ;;
  named) while [ ! -f data/stop.flag ]; do cloudflared tunnel run --protocol http2 --no-autoupdate --token "$CF_TOKEN" >> "$LOG" 2>&1; sleep 10; done ;;
  quick) while [ ! -f data/stop.flag ]; do quick; sleep 30; done ;;
esac
