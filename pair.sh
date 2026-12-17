#!/data/data/com.termux/files/usr/bin/bash
# Link WhatsApp: asks WhatsApp for ONE pairing code at the moment you are ready, then shows it big.
# (Old versions printed the code while the link was still starting, so it expired before you saw it.)
cd "$(dirname "$0")" || exit 1
if grep -q '"registered":true' data/auth_info/creds.json 2>/dev/null; then echo "WhatsApp is already linked."; exit 0; fi
bash ./isup.sh || { echo "The app is not running. Start it first (bash start.sh)."; exit 1; }
set -a; . ./.env 2>/dev/null; set +a
echo
echo ">>> Linking WhatsApp number +${WA_NUM}  (folder: $(basename "$(pwd)"))"
echo ">>> If your WhatsApp has 2 accounts, SWITCH to this number first, then continue."
echo "1) On your MAIN phone open: WhatsApp > Linked devices > Link a device"
echo "2) Tap 'Link with phone number instead' - the screen that waits for an 8-character code."
read -r -p "3) When that screen is open, press ENTER here: " _ < /dev/tty
rm -f data/pair_code; touch data/pair.now
echo "Asking WhatsApp for your code..."
for i in $(seq 1 30); do [ -s data/pair_code ] && break; sleep 1; done
if [ -s data/pair_code ]; then
  echo; echo "######################################"; echo "   CODE:   $(cat data/pair_code)"; echo "######################################"
  echo "Type it NOW (valid about 1 minute). Do not request another code."
  for i in $(seq 1 90); do
    grep -q '"registered":true' data/auth_info/creds.json 2>/dev/null && { echo "Linked!  Open the keypad link and log in with your PIN."; exit 0; }
    sleep 2
  done
  echo "Not linked yet. If the code expired, WAIT 10 minutes, then run: bash pair.sh"
else
  echo "No code received. Open the keypad link: the home page shows the reason (for example rate-overlimit = wait several hours)."
fi
