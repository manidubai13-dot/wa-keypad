#!/data/data/com.termux/files/usr/bin/bash
# Optional PIN:  bash set-pin.sh 1234  (turn a PIN on / change it)   |   bash set-pin.sh off  (no PIN)
cd "$(dirname "$0")" || exit 1
[ -f .env ] || { echo "Run install.sh first"; exit 1; }
NEW="$1"
if [ "$NEW" = "off" ] || [ "$NEW" = "none" ]; then
  sed -i "/^NO_PIN=/d" .env; echo "NO_PIN='1'" >> .env; rm -f data/sessions.json
  echo "PIN is OFF. Anyone who has your link can open your WhatsApp: keep the link private."
  read -r -p "Restart now so it applies? [Y/n]: " G
  case "$G" in n|N) echo "Run: bash start.sh";; *) exec bash "$(pwd)/start.sh";; esac
  exit 0
fi
[ -z "$NEW" ] && read -r -p "New PIN (4+ letters or digits): " NEW < /dev/tty
NEW="$(echo "$NEW" | tr -d ' \r\n')"
case "$NEW" in *[!A-Za-z0-9]*|"") echo "Use only letters and digits, no spaces."; exit 1;; esac
[ "${#NEW}" -ge 4 ] || { echo "Too short (min 4)."; exit 1; }
sed -i "/^NO_PIN=/d" .env
sed -i "s/^APP_PASSPHRASE=.*/APP_PASSPHRASE='$NEW'/" .env
rm -f data/sessions.json   # logs everyone out
echo "PIN changed to: $NEW"
read -r -p "Restart now so it applies? [Y/n]: " G
case "$G" in n|N) echo "Run: bash start.sh";; *) exec bash "$(pwd)/start.sh";; esac
