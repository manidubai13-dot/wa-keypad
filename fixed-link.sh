#!/data/data/com.termux/files/usr/bin/bash
# Switch to a FIXED link with a free ngrok account (the link never changes).
#   1) sign up free at https://dashboard.ngrok.com/signup
#   2) copy "Your Authtoken" from https://dashboard.ngrok.com/get-started/your-authtoken
#   3) run:  bash ~/wa-keypad/fixed-link.sh      (or: bash fixed-link.sh YOUR_TOKEN)
# ngrok gives every free account ONE fixed address (name.ngrok-free.dev); it is assigned automatically.
# Free plan: a one-time "Visit Site" page per browser every 7 days, and about 1 GB of traffic per month.
cd "$(dirname "$0")" || exit 1
[ -f .env ] || { echo "Run the install command first."; exit 1; }
T="$1"; [ -n "$T" ] || read -r -p "Paste your ngrok authtoken: " T < /dev/tty
T="$(echo "$T" | tr -dc 'A-Za-z0-9_')"
[ "${#T}" -ge 20 ] || { echo "That does not look like an authtoken (it is long). Nothing changed."; exit 1; }
bash ./stop.sh quiet
sed -i "/^TUNNEL_MODE=/d;/^NGROK_TOKEN=/d;/^NGROK_DOMAIN=/d" .env
printf "TUNNEL_MODE='ngrok'\nNGROK_TOKEN='%s'\nNGROK_DOMAIN=''\n" "$T" >> .env
WA_QUICK=1 WA_NOSTART=1 bash ./install.sh
echo "Starting with the ngrok link..."
exec bash ./start.sh
