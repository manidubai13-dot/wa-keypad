# WhatsApp Keypad Bridge

Use WhatsApp on a **keypad phone** (Nokia, Jio Phone, Cloud Phone, Opera Mini browser). A spare **Android phone** runs a small private web page; the keypad phone opens it to read and send messages, photos, PDFs, documents and voice notes.

> **Risk:** this uses Baileys, an *unofficial* WhatsApp library. WhatsApp may restrict accounts that use it. Try a non-critical number first. Everyone runs their OWN copy; never share your PIN or link.

## You need
- **Spare Android phone** with internet, kept on charge (this runs the app). iPhone owners: use a spare Android too - an iPhone cannot run it.
- **Main phone** with WhatsApp (Android or iPhone), needed to link once. Open WhatsApp on it at least every ~2 weeks.
- **Keypad phone** with a web browser.

---

## Setup (on the spare Android)

### 1. Install Termux
Termux is the app where you paste commands. Download it from **F-Droid**: https://f-droid.org/packages/com.termux/ (tap *Download APK*, allow "install unknown apps").
**Do not use the Google Play version - it is outdated and will not work.**

### 2. Stop Android killing it
Settings > Apps > **Termux** > Battery > **Unrestricted**.

### 3. Paste the ONE command
Open Termux, paste this, press Enter:

```
curl -fsSL https://raw.githubusercontent.com/manidubai13-dot/wa-keypad/main/get.sh | bash -s manidubai13-dot
```

**Use this same command every time** - first install, update, or start. It always downloads the newest GitHub version, keeps your settings, and starts the app (no questions after the first time).

Termux asks nothing about config files, PIN, link type, SMS or file access. The only things you do:

| Moment | What you do |
|---|---|
| **Number** | Type your WhatsApp number, country code first, digits only (UAE `971501234567`), press Enter |
| Android asks to allow file access | Tap **Allow** |

There is **no PIN** (nothing to type on the keypad phone); keep your link private. A PIN can be added later with `bash ~/wa-keypad/set-pin.sh 4821`. The link is the free Cloudflare quick link; a watchdog restarts the app or link by itself if they stop working.

### 4. Link WhatsApp (once)
1. On the main phone: WhatsApp > **Linked devices > Link a device > Link with phone number instead**. Leave that screen open.
2. In Termux press **Enter**. An 8-character code appears.
3. Type it in WhatsApp within 1 minute. Request only ONE code at a time.

### 5. Open your link
The **last thing Termux prints** is your **LOGIN PIN** and your **LINK**. Open the link on the keypad phone and bookmark it. Bookmark the **ONE-PRESS LOGIN** link (`.../login?k=PIN`) and you never type the PIN.
Lost them? `bash ~/wa-keypad/wa-menu.sh` > **5**.

> With the free quick link, the address changes every time the app starts. Check menu **5** after a restart, or choose the SMS option, or use a fixed Cloudflare link.

---

## Files
- **Receive:** photos show as pictures. A PDF shows a **picture of page 1**, plus **[Open PDF]**. **[Download original]** gives the untouched file (PDF stays PDF, Word stays Word). Word/Excel have no preview, only download.
- **Send** (keypad browsers cannot pick files):
  1. Put the file in the Android phone's **Download** folder.
  2. In the chat on the keypad phone choose **[Choose file from the Android phone's Download folder]**.
  3. Press **Reload** if it is not listed, then **Send as file (original)**. Max 16 MB.
  If it says "Cannot read", run `termux-setup-storage` in Termux and tap Allow.

---

## Commands (type in Termux)
Easiest: `bash ~/wa-keypad/wa-menu.sh` - a numbered menu with everything below.

| Do this | Command / menu |
|---|---|
| Start | `bash ~/wa-keypad/start.sh` (menu 1) |
| Stop | `bash ~/wa-keypad/stop.sh` (menu 2) |
| Restart | menu 3 |
| Show URL + PIN | menu **5** |
| Change PIN (or `off`) | `bash ~/wa-keypad/set-pin.sh 4821` (menu 6) |
| New WhatsApp code | `bash ~/wa-keypad/pair.sh` (menu 4) |
| Diagnose (hides passwords) | `bash ~/wa-keypad/diag.sh` (menu 8) |
| Reset WhatsApp link (keeps PIN) | `bash ~/wa-keypad/reset-link.sh` (menu 9) |
| Update from GitHub | `bash ~/wa-keypad/update.sh` (menu U) |
| Test with fake chats | `bash ~/wa-keypad/start.sh demo` |

Menu **5** also shows how many **browsers are logged in** and how many WhatsApp numbers this phone has linked. To see devices linked to your WhatsApp, open WhatsApp on the main phone > **Linked devices**.

### Updates are automatic
Every time the app starts (menu 1, `start.sh`, reboot with Termux:Boot) it first downloads the newest code from GitHub. Your PIN and WhatsApp link are kept.

### Update, start or reinstall
- **Update + start:** paste the Step 3 command again. Nothing else needed.
- **Full re-setup** (new PIN, new number, new link): add the word `ask` at the end, answer **n**, link WhatsApp again:
  `curl -fsSL https://raw.githubusercontent.com/manidubai13-dot/wa-keypad/main/get.sh | bash -s manidubai13-dot wa-keypad ask`

### Stop or exit completely
- **Stop the app:** `bash ~/wa-keypad/stop.sh` (or menu 2). It stays stopped until you start it. If it says WARNING, close Termux completely (notification > Exit) and open it again.
- **Cancel linking:** press **Ctrl+C** (volume-down + C) - this stops everything. On the main phone remove the new device under Linked devices.
- **Close Termux:** type `exit`, or pull down the notification and tap **Exit**. The app is stopped too.
- **Leave the menu:** choose `0`.

---

## Two (or more) WhatsApp numbers - one Android phone
**iPhone with two numbers? Same thing:** the iPhone only holds WhatsApp; a spare Android runs one copy per number. Each number gets its **own folder, own PIN, own link**.

Run one command per number. The last word is the folder name - **a new name = a new number**:

```
curl -fsSL https://raw.githubusercontent.com/manidubai13-dot/wa-keypad/main/get.sh | bash -s manidubai13-dot wa-keypad
curl -fsSL https://raw.githubusercontent.com/manidubai13-dot/wa-keypad/main/get.sh | bash -s manidubai13-dot wa-keypad2
curl -fsSL https://raw.githubusercontent.com/manidubai13-dot/wa-keypad/main/get.sh | bash -s manidubai13-dot wa-keypad3
```

1. Number 1: run the first line, answer the questions with number 1 and link it.
2. Open a new Termux window: swipe in from the left edge (or press Back) and tap **New session** (+).
3. Number 2: run the second line. Answer with **number 2**. The port is chosen automatically and a new link is made.
4. **Before linking number 2, switch your WhatsApp app to the account of number 2.** The code only works for the account that is open. The screen shows `Linking WhatsApp number +...` so you can check.
5. Each copy prints its own **number, PIN and link at the end**. Tell them apart by the number shown.

Control a copy by using its folder name in the commands: `bash ~/wa-keypad2/wa-menu.sh`, `bash ~/wa-keypad2/stop.sh`, and so on.

**Wrong number linked / second copy shows the first number?** You probably re-ran the command with the first folder name. Run the command with the right folder name and choose a full re-setup:
```
curl -fsSL https://raw.githubusercontent.com/manidubai13-dot/wa-keypad/main/get.sh | bash -s manidubai13-dot wa-keypad2 ask
```
Answer **n** to keep-settings, type the new number; the old WhatsApp link in that folder is removed automatically.

---

## Problems
- **"Your number logged out" notification:** WhatsApp sends it when a linked device is dropped. Causes: Android stopped Termux (Step 2), two copies on one number, re-linking too often, main WhatsApp unused for ~2 weeks, or WhatsApp rejecting unofficial clients. Run `diag.sh`.
- **No link shown:** wait 2.5 minutes, run `diag.sh`.
- **"Couldn't link device":** wrong number (`grep WA_NUM ~/wa-keypad/.env`; UAE = 971 + 9 digits, India = 91 + 10), code older than 1 minute, or wrong WhatsApp account. Remove old linked devices, wait 10 minutes, try ONCE.
- **rate-overlimit:** `stop.sh`, wait several hours, try once.
- **PDF has no picture:** `pkg install poppler`, then restart.
- **Update not applied:** run `bash ~/wa-keypad/update.sh`, then restart.

---

## iPhone owners
Keep WhatsApp on the iPhone and run Steps 1-5 above on a **spare Android**. (Raspberry Pi / VPS users can use Docker instead:)
```
git clone https://github.com/manidubai13-dot/wa-keypad && cd wa-keypad
nano .env     # APP_PASSPHRASE='yourpin'   WA_NUM='971XXXXXXXXX'   CF_TOKEN='eyJ...'
docker compose up -d --build
docker compose exec wa touch /data/pair.now ; sleep 6 ; docker compose exec wa cat /data/pair_code
```
Run the last line when WhatsApp shows "Link with phone number instead".

## Notes
- Only history WhatsApp sends at link time appears; older chats fill in as messages arrive.
- "Unknown 1234" contacts: use **Save name** in the chat.
- Never upload `.env` or `data/` to GitHub.
