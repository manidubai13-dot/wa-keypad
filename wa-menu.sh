#!/data/data/com.termux/files/usr/bin/bash
# wa-menu.sh - control panel for WhatsApp Keypad Bridge (Termux)
#   bash ~/wa-keypad/wa-menu.sh            menu
#   bash ~/wa-keypad/wa-menu.sh widgets    (re)create the home-screen buttons
cd "$(dirname "$0")" || exit 1
APP="$(pwd)"
envv() { grep -m1 -E "^$1=" .env 2>/dev/null | cut -d= -f2- | tr -d "' \""; }
running() { bash ./isup.sh; }
linked()  { grep -q '"registered":true' data/auth_info/creds.json 2>/dev/null; }

info() {
  local st="STOPPED"; running && st="RUNNING"
  local ln="NOT LINKED yet (choose 4)"; local li; li="$(sed -n 's/.*"me":{"id":"\([0-9]*\).*/\1/p' data/auth_info/creds.json 2>/dev/null | head -1)"
  linked && ln="linked to +${li:-?}"
  if linked && [ -n "$li" ] && [ "$li" != "$(envv WA_NUM)" ]; then ln="$ln  !! DIFFERENT from WA_NUM +$(envv WA_NUM): choose 9 to re-link"; fi
  local url; url="$(cat data/public_url 2>/dev/null)"; [ -n "$url" ] || url="(none yet - start the app and wait up to 2 minutes)"
  echo "=================================================="
  echo " APP      : $st        WHATSAPP: $ln"
  echo "--------------------------------------------------"
  if [ "$(envv NO_PIN)" = "1" ]; then echo " LOGIN PIN: none (the link is the key, keep it private)"; else
    echo " LOGIN PIN (type on the keypad phone):"; echo "      $(envv APP_PASSPHRASE)"
    echo " One-press login bookmark: $url/login?k=$(envv APP_PASSPHRASE)"
  fi
  local gp tp; gp="$(envv GH_PAGES)"; tp="$(envv LINK_TOPIC)"
  [ -n "$gp" ] && [ -n "$tp" ] && { echo "--------------------------------------------------"; echo " PERMANENT LINK (needs go.html on your GitHub page):"; echo "      $gp/go.html#$tp"; echo " TEXT version (if the page above only says Finding):"; echo "      https://ntfy.sh/$tp/raw?poll=1&since=latest"; }
  echo "--------------------------------------------------"
  echo " URL (bookmark on the keypad phone):"
  echo "      $url"
  echo "--------------------------------------------------"
  local br; br="$(node -e 'try{const s=JSON.parse(require("fs").readFileSync("data/sessions.json","utf8"));console.log(Object.values(s).filter(t=>t>Date.now()).length)}catch{console.log(0)}' 2>/dev/null)"
  local nn=0 d; for d in "$HOME"/*/data/auth_info/creds.json; do [ -f "$d" ] && grep -q '"registered":true' "$d" && nn=$((nn+1)); done
  echo " Browsers logged in to THIS copy: ${br:-0}   (Logout / change PIN removes them)"
  echo " WhatsApp numbers linked on this phone: $nn   (each copy = 1 number)"
  echo " Devices linked to your WhatsApp: open WhatsApp on main phone > Linked devices"
  echo "--------------------------------------------------"
  echo " Link type: $(envv TUNNEL_MODE)  $( [ "$(envv TUNNEL_MODE)" = ngrok ] && [ -z "$(envv NGROK_DOMAIN)" ] && echo '(no static domain: link changes each start)')"
  echo "=================================================="
  command -v termux-clipboard-set >/dev/null 2>&1 && [ -s data/public_url ] && { cat data/public_url | termux-clipboard-set; echo "(URL copied to clipboard)"; }
}

do_start() {
  if running; then echo "Already running."; return; fi
  mkdir -p data; nohup bash ./start.sh bg > data/start.log 2>&1 &
  echo "Starting... (link can take up to 2 minutes)"
  for i in $(seq 1 75); do [ -s data/public_url ] && break; sleep 2; done
  info
}
do_stop() { bash ./stop.sh; }
do_restart() { do_stop; sleep 2; do_start; }
do_pair() { running || do_start; bash ./pair.sh; }
do_pin() {
  read -r -p "New PIN (4+ letters/digits), or  off  for none: " p
  echo n | bash ./set-pin.sh "$p" && { echo "Restarting to apply..."; do_restart; }
}
do_reset() {
  echo "This WIPES the WhatsApp link. You will link again from the main phone."
  read -r -p "Type YES to continue: " a; [ "$a" = "YES" ] || return 1
  do_stop; rm -rf data/auth_info data/chats.json data/names.json data/media data/pair_code
  echo "In WhatsApp > Linked devices remove the old device first. Starting again from scratch..."
}
do_newtopic() { # new permanent link (use when the old one leaked)
  T="$(LC_ALL=C tr -dc 'a-z0-9' < /dev/urandom | head -c 24)"
  grep -q "^LINK_TOPIC=" .env && sed -i "s/^LINK_TOPIC=.*/LINK_TOPIC='$T'/" .env || echo "LINK_TOPIC='$T'" >> .env
  echo "New permanent link made. Restarting..."; do_restart
}
do_ai() { # type the AI key here in Termux (much easier than on the keypad phone)
  echo "FREE AI keys (a key is needed, no AI works without one):"
  echo "  1 Gemini  - free key at https://aistudio.google.com/apikey  (open it on a smartphone/laptop browser)"
  echo "  2 Groq    - free key at https://console.groq.com/keys"
  echo "  3 Claude  - paid key from console.anthropic.com"
  read -r -p "Choose 1, 2 or 3: " c
  case "$c" in 1) P=gemini;; 2) P=openai;; 3) P=claude;; *) echo "Cancelled."; return;; esac
  read -r -p "Paste the key here (long-press to paste) and press Enter: " K
  K="$(printf '%s' "$K" | tr -d ' \r\n')"
  [ "${#K}" -ge 20 ] || { echo "That key looks too short. Nothing saved."; return; }
  for kv in "AI_PROVIDER=$P" "AI_KEY=$K"; do
    k="${kv%%=*}"; v="${kv#*=}"
    grep -q "^$k=" .env && sed -i "/^$k=/d" .env
    printf "%s='%s'\n" "$k" "$v" >> .env
  done
  echo "AI saved ($P). Restarting so it takes effect..."; do_restart
  echo "Then on the keypad phone open: More > AI ask. To see the exact error if it fails: open the page /aitest in the same browser."
}
do_widgets() {
  mkdir -p "$HOME/.shortcuts"
  for n in start stop restart show newcode reset; do
    f="$HOME/.shortcuts/$(basename "$APP")-$n"
    printf '#!/data/data/com.termux/files/usr/bin/bash\nbash "%s/wa-menu.sh" %s\nread -r -p "Press Enter to close" _\n' "$APP" "$n" > "$f"; chmod 700 "$f"
  done
  echo "Widget buttons created: $(basename "$APP")-start / -stop / -restart / -show / -newcode / -reset"
  echo "Install the Termux:Widget app (F-Droid), then add its widget to the home screen."
}

menu() {
  while true; do
    clear
    running && echo "  $(basename "$APP")   [RUNNING]  port $(envv PORT)" || echo "  $(basename "$APP")   [STOPPED]  port $(envv PORT)"
    cat <<'M'
  ------------------------------------
  1 Start       2 Stop      3 Restart
  4 Link WhatsApp / get ONE new code
  5 Show PIN + URL
  6 Add / change / remove PIN (optional)
  7 Self-heal log (what the watchdog did)
  8 Diagnose (safe to share)
  9 Reset from scratch (wipe WhatsApp link, link again)
  N New permanent link (if the old one leaked)
  A Set AI key (free Gemini or Groq)
  F Fixed link with ngrok (free account)
  U Update from GitHub now (then choose 3 Restart)
  0 Exit
M
    read -r -p "  Choose: " c
    case "$c" in
      1) do_start;; 2) do_stop;; 3) do_restart;; 4) do_pair;; 5) info;;
      6) do_pin;; 7) tail -n 25 data/watchdog.log 2>/dev/null || echo "nothing logged yet";; 8) bash ./diag.sh;; 9) do_reset;; u|U) bash ./update.sh now;; f|F) bash ./fixed-link.sh;; n|N) do_newtopic;; a|A) do_ai;; 0) exit 0;;
    esac
    read -r -p "  Press Enter..." _
  done
}

case "$1" in
  start) do_start;; stop) do_stop;; restart) do_restart;; show|info) info;;
  newcode|pair) do_pair;; widgets) do_widgets;; reset|fresh) do_reset && exec bash ./start.sh;; newtopic) do_newtopic;; ai) do_ai;; *) menu;;
esac
