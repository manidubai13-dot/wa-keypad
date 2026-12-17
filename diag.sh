#!/data/data/com.termux/files/usr/bin/bash
# Prints a safe status report (no passwords/tokens). Send this when something does not work.
cd "$(dirname "$0")" || exit 1
set -a; . ./.env 2>/dev/null; set +a
echo "== wa-keypad diagnostics =="
echo "link mode: ${TUNNEL_MODE:-?}   PIN length: ${#APP_PASSPHRASE}   WhatsApp number: ${WA_NUM:0:5}***"
printf "app process running: "; bash ./isup.sh && echo yes || echo NO
printf "app answers locally (expect 200): "; curl -s -m 5 -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:${PORT:-3000}/login"
printf "ngrok: "; if command -v ngrok >/dev/null; then ngrok version 2>&1 | head -1; else echo "not installed"; fi
printf "cloudflared: "; command -v cloudflared || echo "not installed"
echo "ngrok static domain: ${NGROK_DOMAIN:-NOT SET (link changes every start)}"
echo "public link: $(cat data/public_url 2>/dev/null || echo none)"
echo "WhatsApp link files saved: $(ls data/auth_info 2>/dev/null | wc -l)"
echo "WhatsApp number actually linked: +$(sed -n 's/.*"me":{"id":"\([0-9]*\).*/\1/p' data/auth_info/creds.json 2>/dev/null | head -1)   (WA_NUM in .env: +${WA_NUM})"
echo "WhatsApp linked (registered): $(grep -q '"registered":true' data/auth_info/creds.json 2>/dev/null && echo yes || echo no)"
U="$(cat data/public_url 2>/dev/null)"
# the link is only probed with:  bash diag.sh link   (probing too early can make a good link look dead for a while)
if [ -n "$U" ] && [ "$1" = "link" ]; then
  printf "public link answers from this phone (200/302 = good, 000 = this phone cannot look it up, 530/502 = tunnel dead): "
  curl -s -m 15 -o /dev/null -w "%{http_code}\n" "$U/login"
  H="${U#https://}"
  printf "link name known to Cloudflare DNS (1 = yes): "; curl -s -m 10 -H 'accept: application/dns-json' "https://cloudflare-dns.com/dns-query?name=$H&type=A" | grep -c '"Answer"'
  printf "tunnel says registered: "; grep -c 'Registered tunnel connection' data/tunnel.log
fi
echo "--- last tunnel log lines ---"
tail -n 15 data/tunnel.log 2>/dev/null | sed -E 's/(authtoken|token)[=: "]+[A-Za-z0-9_.-]+/\1=***/Ig'
echo "--- watchdog (self-heal) log ---"
tail -n 12 data/watchdog.log 2>/dev/null || echo "(nothing yet)"
printf "app /health: "; curl -s -m 5 "http://127.0.0.1:${PORT:-3000}/health"; echo
echo "--- upload diary (last 8) ---"; tail -n 8 data/upload.log 2>/dev/null || echo "no upload tried yet"
