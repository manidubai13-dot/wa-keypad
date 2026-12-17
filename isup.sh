#!/data/data/com.termux/files/usr/bin/bash
# exit 0 if the app of THIS folder is running (works with several copies side by side)
D="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$D/data/node.pid" ]; then
  p="$(cat "$D/data/node.pid" 2>/dev/null)"
  [ -n "$p" ] && tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null | grep -q "app.mjs" && exit 0
fi
for p in $(pgrep -f "[n]ode app.mjs" 2>/dev/null); do
  [ "$(readlink "/proc/$p/cwd" 2>/dev/null)" = "$D" ] && exit 0
done
exit 1
