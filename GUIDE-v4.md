# WhatsApp Keypad Bridge v4.4

## 1. Install (new user)
Open Termux, paste the one command, answer ONE question (your WhatsApp number):
```
curl -fsSL https://raw.githubusercontent.com/manidubai13-dot/wa-keypad/main/get.sh | bash -s manidubai13-dot
```
There is no PIN: nothing to type on the keypad phone, and the link itself is the key (keep it private). A PIN can be added later, optionally: `bash ~/wa-keypad/set-pin.sh 4821` (`off` removes it again). Link type is the free Cloudflare quick link. File access: tap Allow when Android asks. No config-file, SMS or Y/n questions. The same command later = update + start, no questions. `... wa-keypad ask` = change the WhatsApp number of that folder. Second number: use `wa-keypad2` as the folder name.

## 2. When does the link stop working, and what fixes it
| Situation | What happens | Fixed by |
|---|---|---|
| Internet off on the spare Android (short) | WhatsApp reconnects by itself; the free link usually comes back | Automatic |
| Internet off for a long time, then back | The quick link can be dead although Termux runs | Watchdog restarts the tunnel (a NEW quick link appears; the permanent link page finds it) |
| Quick link restarted | Address changes | Permanent link page (below) or ngrok fixed link |
| App stuck / crashed | Page does not answer | Watchdog restarts it after ~2 minutes |
| WhatsApp offline 6+ minutes though internet is fine | | App reconnects itself |
| Android killed Termux (battery saver, memory) | Everything is stopped | Not fixable from inside Termux: set Termux battery to Unrestricted; Termux:Boot restarts it after a reboot; otherwise open Termux and paste the command |
| Spare phone off/rebooted without Termux:Boot | Stopped | Same as above |
| Main phone (iPhone/Android) without internet | Linked devices keep working for a while; WhatsApp unlinks them if the main phone stays offline ~14 days | Open WhatsApp on the main phone every week or two |
| "Replaced" / "unlinked" message on home page | Same number used by two copies, or removed from Linked devices | Stop the other copy, or `bash reset-link.sh` and link again |
| rate-overlimit | Too many link attempts | Wait several hours, try once |
What the watchdog did is in `bash ~/wa-keypad/wa-menu.sh` > 7.

## 3. Fixed link, free
- **Permanent link page (default, no account):** the phone posts its current link to a private topic on ntfy.sh; a page on your GitHub site reads it and forwards you. Upload `go.html` to the folder that serves https://manidubai13-dot.github.io/wa-keypad/ . The installer then prints a PERMANENT LINK (ends with `#` and a 24-letter code; keep it private). It needs scripts to run in your browser. You log in with the PIN again whenever the underlying link changed.
- **ngrok fixed link (free account):** `bash ~/wa-keypad/fixed-link.sh` (menu F), paste your Authtoken. ngrok gives every free account one fixed address, assigned automatically (you cannot choose the name). Free plan: a one-time "Visit Site" page per browser every 7 days and about 1 GB traffic a month.
- **Cloudflare fixed link:** needs your own domain (about $10 a year). Best quality, no warning page.

## 4. Number keys
A small number box (next to the links) works without a Go button: move to it, type the number. Digits pressed anywhere on the page also work if your browser passes them on. Home: 1 Refresh, 2 Chat, 3 More, 8 Old, 9 New, 11/12/13 open that chat. Chat: 1 Back, 2 Attach, 3 Type, 4 Quick, 5 Show, 6 Reload, 7 More, 8 Old, 9 New. Turn the box off in More > Menu. More > 6 Phone test shows whether scripts run and which keys arrive.

## 5. Audio and video
Play opens a player page (not a raw file), so the browser does not offer "save". Voice notes are converted to mp3 and videos to a small 240p copy (needs ffmpeg: `pkg install ffmpeg`). First video play can take up to a minute.

## 6. AI chat
More > AI. Paste a free key on that page (Gemini from aistudio.google.com, or Groq). Key box > Test shows provider, model, key length and the exact error if it fails.

## If the link does not open (v4.5 fix)
1. Wait 30 seconds and press Refresh - a brand new link needs a little time.
2. Open the link on the Nokia, NOT in the Termux phone's own browser test only.
3. Run: `bash ~/wa-keypad/diag.sh` and send me the text. Line "public link answers" tells: 200/302 = good, 530/502 = tunnel dead (it restarts itself), 000 = this phone cannot test it.
4. Use the NEWEST link printed in Termux (the old one stops when Termux restarts). The permanent link page always finds the newest.
5. Always upload ALL files of this package together (delete old files in GitHub first). Mixed old/new files break the update.

## v4.7: link never opens ("server not found")
That means the Cloudflare link name exists only on paper: cloudflared could not connect from the phone. v4.7 tries 4 ways automatically and prints the real error. Never close the Termux window; to see the reason later: `tail -30 ~/wa-keypad/data/tunnel.log`

## Permanent link: where it lives, who can see it
- Your real (temporary) address is posted to the public notice service ntfy.sh under a secret 24-letter name (LINK_TOPIC, made at install, saved ONLY in your phone's .env). It is NOT stored on GitHub.
- The permanent link = GitHub page (go.html, contains no address) + that secret name after the `#`. Whoever has the permanent link can find your real address (and with no PIN, open your chats). Keep it private. If it leaks: `bash wa-menu.sh` -> N (new permanent link).
- Messages on ntfy.sh stay about 12 hours; the phone re-posts every 30 minutes while it is running.

## Sharing the install command with others
Each phone makes its OWN secret name and its OWN WhatsApp link. Nobody gets your address or chats. But phones that use your GitHub repo update from it automatically (you control their code). To be safe they can fork the repo and use their own GitHub name, or put NO_AUTO_UPDATE='1' in .env. Never upload .env or data/ (a .gitignore is included).

## After the phone restarts (no extra apps needed)
Open Termux once (one tap). If the app is not running it starts by itself and shows the STEP 1/2/3 screen. Termux:Boot (optional, F-Droid/GitHub) can do even that tap for you.
