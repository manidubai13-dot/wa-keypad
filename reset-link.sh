#!/data/data/com.termux/files/usr/bin/bash
# Use to link a DIFFERENT WhatsApp number (or when WhatsApp was unlinked / pairing is stuck).
# Wipes the saved WhatsApp link AND the saved chats, so old chats of another account do not mix in.
cd "$(dirname "$0")" || exit 1
bash ./stop.sh
rm -rf data/auth_info data/chats.json data/names.json data/media data/pair_code data/pair.now
echo "Link and old chats wiped (your PIN and login link are kept)."
echo "Check the number:  grep WA_NUM .env   (must be the WhatsApp you want to link, country code first)"
echo "On the OLD phone: WhatsApp > Linked devices > remove the old 'Ubuntu' device. Then wait 2 minutes (avoids rate limit)."
read -r -p "Press Enter to start again..." _
exec bash "$(pwd)/start.sh"
