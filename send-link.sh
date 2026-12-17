#!/data/data/com.termux/files/usr/bin/bash
# Texts the current link to SMS_TO from THIS phone's SIM. Needs Termux:API app + SMS permission.
# "send-link.sh auto" sends only if the link changed since the last text. No arguments = send now.
cd "$(dirname "$0")" || exit 1
set -a; . ./.env 2>/dev/null; set +a
[ -n "$SMS_TO" ] || { echo "No SMS_TO set. Run install.sh and enter the keypad phone number."; exit 1; }
URL="$(cat data/public_url 2>/dev/null)"
[ -n "$URL" ] || { echo "No link yet. Start the app first."; exit 1; }
if [ "$1" = "auto" ] && [ "$(cat data/last_sms_url 2>/dev/null)" = "$URL" ]; then exit 0; fi
command -v termux-sms-send >/dev/null 2>&1 || { echo "SMS is optional. It needs:  pkg install termux-api   AND the Termux:API app (F-Droid) with SMS permission. Skip it if you use a fixed link: just type the link once on the keypad phone."; exit 0; }
if timeout 30 termux-sms-send -n "$SMS_TO" "WhatsApp Keypad link: $URL"; then
  echo "$URL" > data/last_sms_url; echo "Link texted to $SMS_TO"
else
  echo "SMS failed. Install the 'Termux:API' app from F-Droid, allow SMS permission, and check this phone has a SIM."
fi
