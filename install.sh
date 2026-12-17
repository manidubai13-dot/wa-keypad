#!/data/data/com.termux/files/usr/bin/bash
# WhatsApp Keypad Bridge - installer for Termux (Android). Safe to run again.
# New user: ONE question (your WhatsApp number). Everything else is automatic.
set -e
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"
TMPD="${TMPDIR:-$PREFIX/tmp}"; mkdir -p "$TMPD"
export DEBIAN_FRONTEND=noninteractive
APT="-o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-confdef"   # never ask about config files

echo "=== WhatsApp Keypad installer ==="
KEEP=0; [ -f .env ] && KEEP=1
OLDPASS=""; OLDPORT=""; OLDTOPIC=""
if [ "$KEEP" = "1" ]; then
  set -a; . ./.env; set +a
  PASS="${APP_PASSPHRASE:-}"; PORTV="${PORT:-3000}"; NUM="${WA_NUM:-}"; MODE="${TUNNEL_MODE:-quick}"; TOKEN="${CF_TOKEN:-}"
  NGTOKEN="${NGROK_TOKEN:-}"; NGDOM="${NGROK_DOMAIN:-}"; PUBURL="${PUBLIC_URL:-}"; SMSTO="${SMS_TO:-}"; OUTBOXD="${OUTBOX_DIR:-}"; TOPIC="${LINK_TOPIC:-}"
  [ "$MODE" = "none" ] || [ -n "$MODE" ] || MODE=quick
  NOPIN="${NO_PIN:-}"; [ "${#PASS}" -ge 4 ] || { NOPIN=1; PASS=nopin; }   # keeps an existing PIN if you already set one
  if [ "$WA_ASK" = "1" ] || [ -z "$NUM" ]; then NUM=""; fi
  echo "Existing setup found: updating to the newest GitHub version and starting."
else
  PASS=nopin; NOPIN=1   # no PIN: nothing to type on the keypad phone
  MODE=quick; TOKEN=""; NGTOKEN=""; NGDOM=""; PUBURL=""; SMSTO=""; OUTBOXD=""; NUM=""; TOPIC=""
  PORT_DEF=3000
  while :; do   # first port that no OTHER copy on this phone uses
    BUSY=0
    for EF in "$HOME"/*/.env; do [ "$EF" = "$APP_DIR/.env" ] && continue; grep -qsE "^PORT=['\"]?$PORT_DEF['\"]?$" "$EF" && BUSY=1; done
    [ "$BUSY" = "0" ] && break; PORT_DEF=$((PORT_DEF+1))
  done
  PORTV="$PORT_DEF"
fi
[ -n "$TOPIC" ] || TOPIC="$(tr -dc 'a-z0-9' </dev/urandom | head -c 24)"

[ -z "$NUM" ] && [ -n "$WA_NUM_INIT" ] && NUM="$(echo "$WA_NUM_INIT" | tr -dc '0-9' | sed 's/^00//')"   # optional: number given on the command line
if [ -z "$NUM" ]; then
  echo
  echo "Your WhatsApp number, country code first, digits only (UAE 971501234567, India 919876543210)."
  while true; do
    read -r -p "Number: " NUM < /dev/tty
    NUM="$(echo "$NUM" | tr -dc '0-9' | sed 's/^00//')"
    if [ "${#NUM}" -lt 8 ] || [ "${#NUM}" -gt 15 ]; then echo "Enter 8-15 digits."; continue; fi
    case "$NUM" in
      971*) [ "${#NUM}" -ne 12 ] && { echo "UAE numbers are 971 + 9 digits = 12 digits. You typed ${#NUM}."; continue; } ;;
      91*)  [ "${#NUM}" -ne 12 ] && { echo "India numbers are 91 + 10 digits = 12 digits. You typed ${#NUM}."; continue; } ;;
    esac
    echo "Using +$NUM"; break
  done
fi

echo
echo "Installing packages (a few minutes, nothing to answer)..."
if [ "$WA_QUICK" != "1" ]; then apt-get $APT -y update || true; apt-get $APT -y upgrade || true; fi
apt-get $APT -y install nodejs git curl proot procps psmisc
apt-get $APT -y install ffmpeg || echo "(ffmpeg optional: voice notes and audio playback need it)"
apt-get $APT -y install cloudflared || echo "(cloudflared missing: no link will be made)"
apt-get $APT -y install dnsutils || echo "(dnsutils optional: used to know when the link is public)"
apt-get $APT -y install poppler || echo "(poppler optional: PDFs will have no page-1 picture)"
[ -n "$SMSTO" ] && { apt-get $APT -y install termux-api || true; }
npm install --omit=dev --no-audit --no-fund

if [ "$MODE" = "ngrok" ] && command -v ngrok >/dev/null 2>&1; then ngrok update >/dev/null 2>&1 || true; fi
if [ "$MODE" = "ngrok" ] && ! command -v ngrok >/dev/null 2>&1; then
  echo "Installing ngrok..."
  case "$(uname -m)" in armv7l|armv8l|arm) A=arm;; x86_64) A=amd64;; *) A=arm64;; esac
  if curl -fsSL "https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-$A.tgz" -o "$TMPD/ngrok.tgz" \
     && tar -xzf "$TMPD/ngrok.tgz" -C "$PREFIX/bin" ngrok && chmod +x "$PREFIX/bin/ngrok"; then
    rm -f "$TMPD/ngrok.tgz"
  else
    echo "!! Could not install ngrok. Using the Cloudflare quick link."; MODE=quick
  fi
fi
if [ "$MODE" = "ngrok" ] && [ -n "$NGTOKEN" ]; then ngrok config add-authtoken "$NGTOKEN" >/dev/null 2>&1 || true; fi

# Android Download folder access (files saved there can be sent from the keypad phone)
DLD="${WA_DLD:-/storage/emulated/0/Download}"
if [ ! -r "$DLD" ]; then
  echo
  echo ">>> Android will now ask to allow file access: tap ALLOW. <<<"
  termux-setup-storage || true
  for i in $(seq 1 25); do [ -r "$DLD" ] && break; sleep 2; done
fi
if [ -d "$DLD" ]; then mkdir -p "$DLD/wa-send" 2>/dev/null; OUTBOXD="$DLD"; else echo "(No file access yet. Later run: termux-setup-storage)"; fi

GHP="${GH_PAGES_URL:-${GH_PAGES:-}}"
[ -f .env ] && cp .env "$TMPD/env.old" 2>/dev/null || true
cat > .env <<ENVEOF
APP_PASSPHRASE='$PASS'
NO_PIN='$NOPIN'
WA_NUM='$NUM'
TUNNEL_MODE='$MODE'
CF_TOKEN='$TOKEN'
NGROK_TOKEN='$NGTOKEN'
NGROK_DOMAIN='$NGDOM'
PUBLIC_URL='$PUBURL'
SMS_TO='$SMSTO'
OUTBOX_DIR='$OUTBOXD'
LINK_TOPIC='$TOPIC'
GH_PAGES='$GHP'
PORT=$PORTV
ENVEOF
chmod 600 .env
# keep extra settings from the old file (AI key, TIMEZONE, ...)
[ -f "$TMPD/env.old" ] && { grep -vE '^(APP_PASSPHRASE|NO_PIN|WA_NUM|TUNNEL_MODE|CF_TOKEN|NGROK_TOKEN|NGROK_DOMAIN|PUBLIC_URL|SMS_TO|OUTBOX_DIR|LINK_TOPIC|GH_PAGES|PORT)=' "$TMPD/env.old" >> .env || true; rm -f "$TMPD/env.old"; }
# Different number than the one saved in this folder? Remove the old link so the NEW number can be linked.
OLDLINK="$(sed -n 's/.*"me":{"id":"\([0-9]*\).*/\1/p' data/auth_info/creds.json 2>/dev/null | head -1)"
if [ -n "$OLDLINK" ] && [ "$OLDLINK" != "$NUM" ]; then
  echo "This folder was linked to +$OLDLINK but you chose +$NUM. Removing the old WhatsApp link and chats so +$NUM can be linked."
  bash ./stop.sh quiet || true
  rm -rf data/auth_info data/chats.json data/names.json data/media data/pair_code data/pair.now
fi
chmod 700 *.sh 2>/dev/null || true

# 1-tap widget shortcut and auto-start after phone reboot (needs the Termux:Boot app)
mkdir -p "$HOME/.shortcuts" "$HOME/.termux/boot"
NAME="$(basename "$APP_DIR")"
SC="$HOME/.shortcuts/Start $NAME"
printf '#!/data/data/com.termux/files/usr/bin/bash\nexec bash "%s/start.sh"\n' "$APP_DIR" > "$SC"; chmod 700 "$SC"
printf '#!/data/data/com.termux/files/usr/bin/bash\ntermux-wake-lock\nfor i in $(seq 1 120); do curl -s -m 5 -o /dev/null https://www.cloudflare.com/cdn-cgi/trace && break; sleep 5; done\nexec bash "%s/start.sh" bg\n' "$APP_DIR" > "$HOME/.termux/boot/$NAME"; chmod 700 "$HOME/.termux/boot/$NAME"
bash "$APP_DIR/wa-menu.sh" widgets >/dev/null 2>&1 || true
# Works WITHOUT the Termux:Boot app: when you open Termux (one tap after a phone restart) and the app is not running, it starts by itself.
HOOKM="# wa-keypad autostart $APP_DIR"
if ! grep -qF "$HOOKM" "$HOME/.bashrc" 2>/dev/null; then
  {
    echo "$HOOKM"
    echo "if [ -f \"$APP_DIR/start.sh\" ] && ! bash \"$APP_DIR/isup.sh\" >/dev/null 2>&1 && [ -z \"\$(find \"$APP_DIR/data/hook.lock\" -mmin -3 2>/dev/null)\" ]; then mkdir -p \"$APP_DIR/data\"; touch \"$APP_DIR/data/hook.lock\"; bash \"$APP_DIR/start.sh\"; fi"
  } >> "$HOME/.bashrc"
fi

echo
echo "=== Installed. Starting now ==="
echo "* Keep this phone charging. Android Settings > Apps > Termux > Battery > Unrestricted."
echo "* Menu any time:  bash $APP_DIR/wa-menu.sh   (option 5 shows your PIN and link)"
[ -n "$WA_NOSTART" ] && exit 0
exec bash "$APP_DIR/start.sh"
