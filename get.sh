#!/data/data/com.termux/files/usr/bin/bash
# ONE-COMMAND INSTALL (run inside Termux):
#   curl -fsSL https://raw.githubusercontent.com/manidubai13-dot/wa-keypad/main/get.sh | bash -s manidubai13-dot
# Second WhatsApp number (own folder):  ... | bash -s manidubai13-dot wa-keypad2
# Change the WhatsApp number of a folder:  ... | bash -s manidubai13-dot wa-keypad ask
# Same command every time = update to the newest GitHub version, keep settings, start the app.
set -e
GH="$1"
if [ -z "$GH" ]; then echo "Usage: ... | bash -s manidubai13-dot"; exit 1; fi
case "$GH" in */*) REPO="$GH";; *) REPO="$GH/wa-keypad";; esac

echo "== Preparing Termux =="
export DEBIAN_FRONTEND=noninteractive
apt-get -o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-confdef -y install git curl
FOLDER="${2:-wa-keypad}"
case "$FOLDER" in *[!A-Za-z0-9_-]*|"") echo "Folder name: letters, digits, - or _ only."; exit 1;; esac
DIR="$HOME/$FOLDER"
if [ -d "$DIR/.git" ]; then
  # force-update to the newest GitHub code (settings in .env and data/ are kept)
  git -C "$DIR" config core.fileMode false
  if git -C "$DIR" fetch -q origin; then
    B="$(git -C "$DIR" symbolic-ref -q --short refs/remotes/origin/HEAD | sed 's#^origin/##')"
    git -C "$DIR" rev-parse -q --verify "origin/$B" >/dev/null 2>&1 || B=main
    git -C "$DIR" rev-parse -q --verify "origin/$B" >/dev/null 2>&1 || B=master
    git -C "$DIR" reset -q --hard "origin/$B" && echo "Updated to the newest version."
  else
    echo "(could not reach GitHub, using the existing copy)"
  fi
else
  if [ -e "$DIR" ]; then mv "$DIR" "$DIR-old-$(date +%s)"; fi
  git clone "https://github.com/$REPO" "$DIR"
  git -C "$DIR" config core.fileMode false
fi
chmod 700 "$DIR"/*.sh 2>/dev/null
# Already set up: no questions, just update + start. The word "ask" re-asks only the WhatsApp number.
if [ -f "$DIR/.env" ]; then export WA_QUICK=1; [ "$3" = "ask" ] && export WA_ASK=1; fi
export WA_NUM_INIT="$4"
OWNER="${REPO%%/*}"; RNAME="${REPO##*/}"; export GH_PAGES_URL="https://$OWNER.github.io/$RNAME"
# stdin is the download pipe, so give the installer the real keyboard
exec bash "$DIR/install.sh" < /dev/tty
