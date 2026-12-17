#!/data/data/com.termux/files/usr/bin/bash
# Pulls the newest code from GitHub. Your settings (.env) and WhatsApp link (data/) are never touched.
# Run by hand:  bash ~/wa-keypad/update.sh      (start.sh also runs it every time it starts)
cd "$(dirname "$0")" || exit 1
# NO_AUTO_UPDATE=1 in .env = only update when you run:  bash update.sh now
[ "$1" != "now" ] && grep -q "^NO_AUTO_UPDATE=.1." .env 2>/dev/null && { echo "update: automatic updates are off (NO_AUTO_UPDATE)."; exit 0; }
[ -d .git ] || { echo "update: this folder is not a GitHub copy. Run the install command again."; exit 1; }
git config core.fileMode false          # chmod changes must not block updates
OLD="$(git rev-parse HEAD 2>/dev/null)"
if ! timeout 40 git fetch -q origin 2>/dev/null; then echo "update: no internet or GitHub unreachable - using the copy you have."; exit 0; fi
B="$(git symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null | sed 's#^origin/##')"
git rev-parse -q --verify "origin/$B" >/dev/null 2>&1 || B=main
git rev-parse -q --verify "origin/$B" >/dev/null 2>&1 || B=master
git reset -q --hard "origin/$B" || { echo "update: could not apply the update."; exit 1; }
chmod 700 ./*.sh 2>/dev/null
NEW="$(git rev-parse HEAD 2>/dev/null)"
if [ "$OLD" != "$NEW" ]; then
  echo "update: new version downloaded ($(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package.json))."
  git diff --name-only "$OLD" "$NEW" 2>/dev/null | grep -q '^package.json$' && npm install --omit=dev --no-audit --no-fund
else
  echo "update: already the newest version ($(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package.json))."
fi
exit 0
