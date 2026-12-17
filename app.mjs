// WhatsApp Keypad Bridge v4 - hardened, single file, no front-end JavaScript.
import express from "express";
import multer from "multer";
import pino from "pino";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import makeWASocket, {
  useMultiFileAuthState,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  DisconnectReason,
  Browsers,
  BufferJSON,
} from "@whiskeysockets/baileys";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------- config (.env file, then real environment) ----------
try {
  const t = fs.readFileSync(path.join(__dirname, ".env"), "utf8");
  for (const line of t.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (v.length > 1 && ((v[0] === "'" && v.at(-1) === "'") || (v[0] === '"' && v.at(-1) === '"'))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
} catch {}

const DEMO = process.env.DEMO === "1"; // try the web pages without linking WhatsApp
const PASS = (process.env.APP_PASSPHRASE || "").replace(/\s/g, "");
const FULL_HISTORY = process.env.FULL_HISTORY === "1"; // experimental: ask WhatsApp for more old chats (re-link needed)
const PHONE = (process.env.WA_NUM || "").replace(/[^0-9]/g, "");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1"; // only the tunnel can reach it
const MEDIA_HOURS = Number(process.env.MEDIA_HOURS || 24);
const NO_PIN = process.env.NO_PIN === "1"; // no login page at all (anyone with the link can read your chats!)
const MAX_MSGS = Math.min(2000, Math.max(200, Number(process.env.MAX_MSGS || 300))); // messages kept per chat
const READ_RECEIPTS = process.env.READ_RECEIPTS !== "0"; // blue ticks when you open a chat
const QUICK = (process.env.QUICK_REPLIES || "OK,Yes,No,Thanks,Call me,On my way,Will call later,Busy now").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 8);
const MAX_FILE = 16 * 1024 * 1024;
if (!NO_PIN && PASS.length < 4) {
  console.error("ERROR: APP_PASSPHRASE (your PIN) in .env must be at least 4 characters. Run: bash set-pin.sh");
  process.exit(1);
}

const DATA = process.env.DATA_DIR || path.join(__dirname, DEMO ? "data-demo" : "data");
const AUTH_DIR = path.join(DATA, "auth_info");
const MEDIA_DIR = path.join(DATA, "media");
const TMP_DIR = path.join(DATA, "tmp");
const OUTBOX_DIR = process.env.OUTBOX_DIR || path.join(DATA, "outbox"); // files put here can be sent from a keypad phone (no file picker needed)
for (const d of [DATA, MEDIA_DIR, TMP_DIR]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
try { fs.mkdirSync(OUTBOX_DIR, { recursive: true }); } catch {}
// Folders the keypad phone can pick files from: the outbox folder AND the Android Download folder (if Termux has storage permission)
const OUT_DIRS = [], OUT_REAL = [];
for (const d of [OUTBOX_DIR, "/storage/emulated/0/Download"]) {
  try { const r = fs.realpathSync(d); if (!OUT_REAL.includes(r)) { OUT_REAL.push(r); OUT_DIRS.push(d); } } catch {}
}
if (!OUT_DIRS.length) OUT_DIRS.push(OUTBOX_DIR);

// ---------- tiny JSON store ----------
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const writeJson = (f, o) => {
  try { fs.writeFileSync(f + ".tmp", JSON.stringify(o), { mode: 0o600 }); fs.renameSync(f + ".tmp", f); } catch (e) { console.error("save failed", e.message); }
};
const F_CHATS = path.join(DATA, "chats.json");
const F_NAMES = path.join(DATA, "names.json");
const F_SESS = path.join(DATA, "sessions.json");
const F_CODE = path.join(DATA, "pair_code");   // current pairing code (read by pair.sh / wa-menu.sh)
const F_TRIG = path.join(DATA, "pair.now");   // pair.sh creates this when the user is ready for a code
let chats = DEMO ? {} : readJson(F_CHATS, {});
let names = readJson(F_NAMES, {});
names.custom ||= {}; // names you typed yourself
names.book ||= {};   // {jid: {n: saved contact name, p: their own WhatsApp name}}
names.lid ||= {};    // {xxx@lid: yyy@s.whatsapp.net}
names.groups ||= {}; // {group jid: subject}
let sessions = readJson(F_SESS, {});
let saveTimer = null;
function saveSoon() { if (!saveTimer) saveTimer = setTimeout(flush, 10000); }
function flush() {
  clearTimeout(saveTimer); saveTimer = null;
  if (DEMO) return;
  writeJson(F_CHATS, chats); writeJson(F_NAMES, names);
}
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { flush(); process.exit(0); });

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nl = (s) => esc(s).replace(/\r?\n/g, "<br>");
const q = encodeURIComponent;
const JID_OK = /^[0-9]+(-[0-9]+)?@(s\.whatsapp\.net|g\.us|lid)$/;
const safeId = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60) || String(Date.now());
const skipJid = (j) => !j || j === "status@broadcast" || j.endsWith("@broadcast") || j.endsWith("@newsletter");
const fmtTime = (ts) => new Date(ts).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const num = (jid) => jid.split("@")[0].split(":")[0];
const stripDev = (j) => String(j || "").replace(/:\d+@/, "@");
const toMs = (t) => (t && typeof t === "object" && t.toNumber ? t.toNumber() : Number(t || 0)) * 1000 || Date.now();
const cleanName = (s) => path.basename(String(s || "file")).replace(/[^\w.\- ]/g, "_").slice(0, 80) || "file";

// ---------- look & feel: WhatsApp colours + fonts, still NO JavaScript (keypad browsers) ----------
if (!process.env.TZ) process.env.TZ = process.env.TIMEZONE || "Asia/Dubai"; // Termux often runs on UTC; set TIMEZONE in .env to change
const CSS = `body{margin:0;font:15px/1.4 Arial,Helvetica,sans-serif;background:#E9F0EC;color:#1B1B1B}a{color:#0B5A4C;font-weight:bold}img{border:0}small{color:#2B2B2B;font-size:12px}` +
`.hd,.bar{background:#075E54;color:#fff;padding:3px 6px}.hd a,.bar a{color:#fff;text-decoration:underline}.t{font-size:16px;font-weight:bold}.t small{color:#DFF5EF;font-weight:normal}.k{line-height:1.7}.k b{color:#FFE082}` +
`.hd form{margin:3px 0}.hd input{width:55%}.w{padding:6px}.box{background:#F7F3EA;border:1px solid #B9B3A3;padding:6px;margin:6px 0}.warn{background:#FBEBB5;border:1px solid #C9A227;padding:6px;margin:6px;color:#1B1B1B}` +
`.row{padding:8px 6px;background:#F4EFE3}.row.alt{background:#DCEAE3}hr{border:0;border-top:2px solid #8FB3A6;margin:0;height:0}.new{color:#0A5C00;font-weight:bold}` +
`.cb{background:#D9E4DD;padding:4px}.msg{margin:8px 0}.b{padding:5px 7px;border:1px solid #9FA89F;word-wrap:break-word}.me{background:#CFE8BF;margin-left:10%}.them{background:#F6F1E6;margin-right:10%}.tm2{font-size:12px;color:#2B2B2B;margin-top:3px}.rx{margin-top:3px;border:1px solid #A9A38F;background:#F6F1E6;padding:0 4px}.e{vertical-align:middle}.ti{vertical-align:middle}` +
`.q{display:inline}.big{width:96%;font-size:15px}button{font-size:14px}.nb{width:1.8em;font-size:14px;text-align:center}` +
`.aiw{background:#F8FAFD;padding:6px;color:#1F1F1F}.aih{background:#F0F4F9;color:#1F1F1F;padding:4px 6px;border-bottom:1px solid #C7D1E0}.aih a{color:#0B57D0}.aih .t{font-size:16px;color:#1F1F1F}.aih .k b{color:#B3261E}.aih .k a{color:#0B57D0}.aig{font-size:20px;margin:10px 2px;color:#0B57D0}.aiu{background:#D3E3FD;border-radius:14px;padding:6px 10px;margin:8px 0 8px 18%;color:#041E49}.aia{background:#fff;border-left:4px solid #0B57D0;border-radius:6px;padding:6px 8px;margin:8px 8% 8px 0;color:#1F1F1F}.aib{display:inline-block;background:#E9EEF6;border:0;border-radius:14px;padding:5px 10px;margin:3px 3px 0 0;color:#1F1F1F}.aie{background:#FFE9E7;border-radius:6px;padding:6px;margin:8px 0;color:#410E0B}.ais{background:#0B57D0;color:#fff;border:0;border-radius:14px;padding:5px 14px}`;
// Number keys on the keypad: a tiny script (no files to download) reads the page's key list and opens the link for the digit(s) pressed
const KJS = `(function(){var e=document.getElementById("wk");if(!e)return;var m={};try{m=JSON.parse(e.getAttribute("data-k"))}catch(x){return}var b="",t=null,nb=document.getElementById("nb");function more(){for(var k in m){if(k.length>b.length&&k.indexOf(b)===0)return true}return false}function fire(){var u=m[b];b="";if(nb)nb.value="";if(u)location.href=u}function step(){if(t)clearTimeout(t);if(!b)return;if(m[b]&&!more()){fire();return}if(!m[b]&&!more()){b="";if(nb)nb.value="";return}t=setTimeout(fire,700)}document.onkeydown=function(ev){ev=ev||window.event;var a=document.activeElement,n=a&&a.tagName;if(n==="INPUT"||n==="TEXTAREA"||n==="SELECT")return;var c=ev.keyCode||ev.which,d=-1,k=ev.key;if(k&&k.length===1&&k>="0"&&k<="9")d=+k;else if(c>=48&&c<=57)d=c-48;else if(c>=96&&c<=105)d=c-96;if(d<0)return;b+=d;step();return false};if(nb){nb.oninput=function(){var v=nb.value.replace(/\\D/g,"");nb.value=v;b=v;step()}}})();`;
const KJS_HASH = crypto.createHash("sha256").update(KJS).digest("base64");
const TJS = `document.getElementById("s").innerHTML="YES, scripts run";document.onkeydown=function(e){e=e||window.event;document.getElementById("k").innerHTML="keyCode "+(e.keyCode||e.which)+" key "+(e.key||"?")};`;
const TJS_HASH = crypto.createHash("sha256").update(TJS).digest("base64");
let FFMPEG = false; execFile("ffmpeg", ["-version"], { timeout: 8000 }, (e) => { FFMPEG = !e; });
const BROWSER_CACHE = process.env.BROWSER_CACHE === "1"; // default OFF: a keypad phone has almost no cache space
const AUTO_MB = Number(process.env.AUTO_MEDIA_MB || 5);   // photos/audio/files bigger than this are fetched only when you press Get; videos always on demand
function page(title, body, head = "") {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${head}<style>${CSS}</style></head><body>${body}${body.includes('id="wk"') ? `<script>${KJS}</script>` : ""}</body></html>`;
}
// auto-refresh is a per-browser choice (cookie wa_auto=1), set from the Menu page
const TEXT_IMG = process.env.TEXT_IMAGES !== "0";
const refreshTag = (req, secs) => (cookieOf(req, "wa_auto") === "1" ? `<meta http-equiv="refresh" content="${secs}">` : "");
const fmtShort = (ts) => {
  const d = new Date(ts), t = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? t : d.toLocaleDateString([], { day: "2-digit", month: "short" }) + " " + t;
};
const AVC = ["#00A884", "#53BDEB", "#E26AB6", "#FFA726", "#7E57C2", "#26A69A"];
const avColor = (s) => AVC[[...s].reduce((a, c) => a + c.codePointAt(0), 0) % AVC.length];
const initial = (s) => ([...String(s).replace(/^[+\s]+/, "")][0] || "#").toUpperCase();
const safeBack = (u) => (/^\/(?!\/)/.test(String(u || "")) ? String(u) : "/");

// ---------- emoji: picture (cached on this phone) + always a text name ----------
const EMO_NAMES = { "\u{1F44D}": "Like", "\u2764": "Love", "\u{1F602}": "Haha", "\u{1F62E}": "Wow", "\u{1F622}": "Sad", "\u{1F64F}": "Thanks", "\u{1F60D}": "Love eyes", "\u{1F60A}": "Smile", "\u{1F601}": "Grin", "\u{1F525}": "Fire", "\u{1F389}": "Party", "\u{1F44F}": "Clap", "\u{1F62D}": "Crying", "\u{1F60E}": "Cool", "\u{1F914}": "Thinking", "\u{1F621}": "Angry", "\u{1F4AF}": "100", "\u2705": "Tick", "\u{1F44C}": "OK", "\u{1F91D}": "Deal", "\u{1F44E}": "Dislike", "\u{1F618}": "Kiss", "\u{1F605}": "Sweat smile", "\u{1F64C}": "Hooray", "\u{1F4AA}": "Strong", "\u{1F389}": "Party", "\u{1F61C}": "Playful", "\u{1F633}": "Shocked", "\u{1F926}": "Facepalm", "\u{1F64B}": "Hand up", "\u{1F31F}": "Star", "\u{1F339}": "Rose", "\u{1F382}": "Cake" };
const emoName = (e) => EMO_NAMES[String(e).replace(/\uFE0F/g, "").replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "")] || "emoji";
function emoCode(e) {
  let cp = [...String(e)].map((c) => c.codePointAt(0).toString(16));
  if (!cp.includes("200d")) cp = cp.filter((x) => x !== "fe0f");
  return cp.join("-");
}
const emoImg = (e, s = 16) => `<img class="e" src="/emo/${emoCode(e)}.png" width="${s}" height="${s}" alt="${esc(e)}">`;
const EMO_RE = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}\uFE0F?|[\u{1F3FB}-\u{1F3FF}])*/gu;
const emoHtml = (html) => { let n = 0; return html.replace(EMO_RE, (m) => (n++ < 12 ? emoImg(m, 18) : m)); };
const linkify = (html) => html.replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a href="${u}">${u.length > 40 ? u.slice(0, 40) + "..." : u}</a>`);
const reactsHtml = (r) => {
  const vals = Object.values(r || {}); if (!vals.length) return "";
  const cnt = {}; for (const v of vals) cnt[v] = (cnt[v] || 0) + 1;
  return `<div class="rx">` + Object.entries(cnt).map(([e, n]) => `${emoImg(e)} <small>${esc(emoName(e))}${n > 1 ? " x" + n : ""}</small>`).join(" &nbsp;") + `</div>`;
};


// ---------- Tamil / Malayalam / Hindi etc: this phone's browser has no font for them, so the SERVER draws them as small pictures ----------
const SCRIPTS = [[/[\u0B80-\u0BFF]/, "NotoSansTamil", "Noto Sans Tamil"], [/[\u0D00-\u0D7F]/, "NotoSansMalayalam", "Noto Sans Malayalam"], [/[\u0900-\u097F]/, "NotoSansDevanagari", "Noto Sans Devanagari"], [/[\u0C00-\u0C7F]/, "NotoSansTelugu", "Noto Sans Telugu"], [/[\u0C80-\u0CFF]/, "NotoSansKannada", "Noto Sans Kannada"], [/[\u0980-\u09FF]/, "NotoSansBengali", "Noto Sans Bengali"]];
let ResvgClass = null, resvgState = "loading"; // loading | ok | missing
import("@resvg/resvg-js").then((m) => { ResvgClass = m.Resvg; resvgState = "ok"; }).catch((e) => { resvgState = "missing"; console.log("Tamil/Malayalam pictures disabled (resvg not installed):", e.message); });
const needsImg = (t) => resvgState !== "missing" && TEXT_IMG && SCRIPTS.some(([re]) => re.test(t));
const txtReg = new Map();
function txtImg(text, size = 15, w = 220) {
  const id = crypto.createHash("sha1").update(size + "|" + w + "|" + text).digest("hex").slice(0, 16);
  if (txtReg.size > 800) txtReg.delete(txtReg.keys().next().value);
  txtReg.set(id, { text, size, w });
  return `<img class="ti" src="/t/${id}.png" alt="${esc(text.slice(0, 50))}">`;
}
const rich = (raw, size = 15, w = 220) => (needsImg(raw) ? plainEmo(raw).split(/\r?\n/).map((l) => (needsImg(l) ? txtImg(l, size, w) : esc(l))).join("<br>") : null);
const plainEmo = (t) => String(t).replace(EMO_RE, (m) => { const n = emoName(m); return n === "emoji" ? "" : "(" + n + ")"; }).replace(/[\u{10000}-\u{10FFFF}]/gu, "").replace(/\uFE0F/g, "");
const shortTxt = (t, n) => { const x = plainEmo(t); const c = [...x]; return c.length > n ? c.slice(0, n).join("") + "..." : x; };
const nameHtml = (t, size = 15) => (needsImg(t) ? txtImg(plainEmo(t), size, 220) : esc(plainEmo(t)));
const prevHtml = (t, n = 34) => { const x = shortTxt(t, n); return needsImg(x) ? txtImg(x, 13, 220) : esc(x); };

// ---------- numbered shortcut keys (the "Key" box works in any browser; accesskey where the browser supports it) ----------
const keysHtml = (items, extra = {}) => {
  const map = { ...extra }; for (const [n, , href] of items) if (href) map[String(n)] = href;
  return `<span class="k" id="wk" data-k="${esc(JSON.stringify(map))}">` + items.filter(([, , href]) => href).map(([n, label, href]) =>
    `<a href="${esc(href)}"${String(n).length === 1 ? ` accesskey="${n}"` : ""}><b>${n}</b> ${esc(label)}</a>`).join(" | ") + ` <input id="nb" class="nb" size="2" maxlength="2" autocomplete="off" title="type a number"></span>`;
};
const goBox = () => "";
function homeData(s, p) {
  let ids = Object.keys(chats).sort((a, b) => (chats[b].lastTs || 0) - (chats[a].lastTs || 0));
  if (s) ids = ids.filter((j) => getName(j).toLowerCase().includes(s) || (chats[j].messages.at(-1)?.text || "").toLowerCase().includes(s) || num(j).includes(s));
  const HP = 12, pages = Math.max(1, Math.ceil(ids.length / HP)), hp = s ? 0 : Math.min(pages - 1, Math.max(0, Number(p) || 0));
  return { ids, pages, hp, list: s ? ids.slice(0, 30) : ids.slice(hp * HP, (hp + 1) * HP) };
}
function contactList(s) {
  let l = Object.entries(names.book).filter(([j, b]) => b.n && !j.endsWith("@lid")).map(([j, b]) => [j, b.n]);
  if (s) l = l.filter(([j, n]) => n.toLowerCase().includes(s) || num(j).includes(s));
  return l.sort((a, b) => a[1].localeCompare(b[1]));
}
// ONE table drives both the header links and the Key box, so they can never disagree
function navKeys(c, o = {}) {
  const J = o.jid ? q(o.jid) : "", cn = (n) => (n ? " (" + n + ")" : "");
  switch (c) {
    case "home": {
      const { hp, pages } = homeData(o.s || "", o.p || 0);
      return [[1, "Refresh", `/?p=${hp}${o.s ? "&s=" + q(o.s) : ""}`], [2, "Chat", "/tools"], [3, "More", "/more"], [8, "Old", hp < pages - 1 ? `/?p=${hp + 1}` : null], [9, "New", hp > 0 ? `/?p=${hp - 1}` : null]];
    }
    case "tools": return [[1, "Back", "/"], [2, "Search / Find", "/search"], [3, "New chat (number)", "/newchat"], [4, "Contacts", "/contacts"]];
    case "more": return [[1, "Back", "/"], [2, "News", "/news"], [3, "AI assistant", "/ai"], [4, "Menu / Auto-refresh", "/menu"], [5, "Logout", "/logout"], [6, "Phone test", "/test"]];
    case "chat": {
      const f = o.f || "all", p = o.p || 0, pages = o.pages || 1, base = `/chat?jid=${J}`;
      return [[1, "Back", "/"], [2, "Attach", `/attach?jid=${J}`], [3, "Type", `/compose?jid=${J}`], [4, "Quick", `/quick?jid=${J}`], [5, "Show", `/filter?jid=${J}`], [6, "Reload", `${base}&f=${f}&p=${p}`], [7, "More", `/cmore?jid=${J}`],
        [8, "Old", p < pages - 1 ? `${base}&f=${f}&p=${p + 1}` : null], [9, "New", p > 0 ? `${base}&f=${f}&p=${p - 1}` : null]];
    }
    case "filter": { const base = `/chat?jid=${J}`, cc = o.counts || {};
      return [[1, "Back", base], [2, "All messages", `${base}&f=all`], [3, "Photos" + cn(cc.img), `${base}&f=img`], [4, "Audio" + cn(cc.audio), `${base}&f=audio`], [5, "Docs" + cn(cc.doc), `${base}&f=doc`], [6, "Videos" + cn(cc.video), `${base}&f=video`], [7, "Links" + cn(cc.link), `${base}&f=link`]]; }
    case "cmore": return [[1, "Back", `/chat?jid=${J}`], [2, "Voice note (typed text)", `/voice?jid=${J}`], [3, "Rename contact", `/rename?jid=${J}`], [4, "Menu", "/menu"]];
    case "msg": return [[1, "Reply", `/compose?jid=${J}&replyTo=${q(o.id || "")}`], [2, "React", `/react?jid=${J}&id=${q(o.id || "")}`], [3, "Forward", `/fwd?from=${J}&id=${q(o.id || "")}`], [4, "Delete", o.mine ? `/del?jid=${J}&id=${q(o.id || "")}` : null], [5, "Back", `/chat?jid=${J}`]];
    case "quick": return [...QUICK.map((t, i) => [i + 1, t.slice(0, 14), `/quick?jid=${J}&pick=${i + 1}`]), [0, "Back", `/chat?jid=${J}`]];
    case "attach": return [[1, "Back", `/chat?jid=${J}`], [2, "Android folder", `/outbox?jid=${J}`]];
    case "outbox": return [[1, "Back", `/attach?jid=${J}`], [2, "Reload list", `/outbox?jid=${J}`]];
    case "news": return [[1, "Tamil Nadu", "/news?t=tn"], [2, "Kerala", "/news?t=kl"], [3, "UAE", "/news?t=uae"], [4, "India", "/news?t=in"], [5, "World", "/news?t=world"], [6, "Reload", `/news?t=${o.t || "tn"}${o.l ? "&l=" + o.l : ""}`], [0, "Home", "/"]];
    case "ai": return [[1, "Back", "/more"], [2, "New topic", "/ai?new=1"]];
    case "menu": return [[1, "Back", "/more"], [2, o.auto ? "Auto: ON (turn off)" : "Auto: OFF (turn on)", `/auto?v=${o.auto ? 0 : 1}&r=/menu`], [3, "Storage / clear space", "/space"]];
    case "space": return [[1, "Back", "/menu"]];
    case "contacts": return [[1, "Back", "/tools"], [2, "First contact", o.top ? `/open?jid=${q(o.top)}` : null]];
    default: return [[1, "Back", safeBack(o.back)], [2, "Home", "/"]];
  }
}
const hdr = (title, c, o, req, extra = "") => `<div class="hd"><b class="t">${esc(title)}</b><br>${keysHtml(navKeys(c, o))}${extra}</div>`;

// ---------- background send jobs: big files are never lost to a browser/tunnel timeout, and errors are SHOWN ----------
const jobs = {}; let lastErr = "";
const hint = (e) => {
  const m = String((e && e.message) || e);
  if (/EACCES|EPERM/.test(m)) return "Termux is not allowed to read this file. In Termux run: termux-setup-storage  and tap Allow. (" + m + ")";
  if (/ENOENT/.test(m)) return "The file is no longer in the folder.";
  if (/closed|not connected|connection/i.test(m)) return "The WhatsApp connection dropped while sending. Check Menu, then try again. (" + m + ")";
  return m;
};
function startJob(fn, label = "") {
  const id = crypto.randomBytes(5).toString("hex"), now = Date.now();
  for (const k of Object.keys(jobs)) if (now - jobs[k].t > 3600000) delete jobs[k];
  jobs[id] = { state: "run", msg: "", t: now, label };
  Promise.race([Promise.resolve().then(fn), new Promise((_, rej) => setTimeout(() => rej(new Error("Timed out after 3 minutes: the internet or WhatsApp is too slow for this file.")), 180000))])
    .then((r) => { jobs[id].state = r && r.error ? "err" : "ok"; jobs[id].msg = (r && r.error) || ""; if (r && r.error) lastErr = r.error; })
    .catch((e) => { jobs[id].state = "err"; jobs[id].msg = hint(e); lastErr = jobs[id].msg; console.log("send failed:", (e && e.stack) || e); });
  return id;
}

// ---------- SMS notification to the keypad phone (optional: NOTIFY_SMS=1 and SMS_TO in .env, needs Termux:API) ----------
const NOTIFY = process.env.NOTIFY_SMS === "1" && !!process.env.SMS_TO;
const notifyAt = {}; let notifyHour = [];
function notifySms(jid, c) {
  if (!NOTIFY || DEMO) return;
  if (jid.endsWith("@g.us") && process.env.NOTIFY_GROUPS !== "1") return;
  const now = Date.now();
  if (now - (notifyAt[jid] || 0) < 10 * 60000) return;            // max 1 SMS per chat per 10 minutes
  notifyHour = notifyHour.filter((t) => now - t < 3600000);
  if (notifyHour.length >= 6) return;                              // max 6 SMS per hour in total
  notifyAt[jid] = now; notifyHour.push(now);
  const last = c.messages.at(-1)?.text || "";
  const body = `WhatsApp: ${getName(jid)} (${c.unread} new)` + (process.env.NOTIFY_TEXT === "1" ? ": " + last.slice(0, 40) : "");
  execFile("termux-sms-send", ["-n", process.env.SMS_TO, body], { timeout: 30000 }, (e) => { if (e) console.log("sms notify failed:", e.message); });
}

// ---------- auth: passphrase -> session cookie, lockout ----------
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const sameStr = (a, b) => crypto.timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));
const lock = {};
const isLocked = (k) => lock[k] && lock[k].until > Date.now();
function addFail(k, max, minutes) {
  const l = (lock[k] = lock[k] || { n: 0, until: 0 });
  if (l.until && l.until <= Date.now()) { l.n = 0; l.until = 0; }
  if (++l.n >= max) { l.until = Date.now() + minutes * 60000; l.n = 0; }
}
const clientIp = (req) => String(req.headers["cf-connecting-ip"] || String(req.headers["x-forwarded-for"] || "").split(",").pop() || req.socket.remoteAddress || "x").trim();
const cookieOf = (req, name) => {
  for (const p of (req.headers.cookie || "").split(";")) {
    const i = p.indexOf("=");
    if (i > 0 && p.slice(0, i).trim() === name) return decodeURIComponent(p.slice(i + 1).trim());
  }
  return "";
};
function isAuthed(req) {
  if (NO_PIN) return true;
  const t = cookieOf(req, "wk");
  if (!t) return false;
  const k = sha(t), e = sessions[k];
  if (!e) return false;
  if (e < Date.now()) { delete sessions[k]; return false; }
  return true;
}
function newSession(req, res) {
  const t = crypto.randomBytes(24).toString("hex");
  const now = Date.now();
  for (const k of Object.keys(sessions)) if (sessions[k] < now) delete sessions[k];
  sessions[sha(t)] = now + 30 * 864e5;
  writeJson(F_SESS, sessions);
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `wk=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`);
}

// ---------- WhatsApp state ----------
let sock = null, isConnected = false, pairingCode = "", lastCodeAt = 0, starting = false, statusNote = "Starting...";
let retryN = 0, mismatch = "";
let pairingTried = false, pairBlockedUntil = 0; // we ask WhatsApp for a pairing code ONLY ONCE per start (repeats cause rate-overlimit)
const groupAsked = new Set(), lidMiss = new Set();
const isRegistered = () => { try { return !!JSON.parse(fs.readFileSync(path.join(AUTH_DIR, "creds.json"), "utf8")).registered; } catch { return false; } };

function ensureChat(jid, name) {
  if (!chats[jid]) chats[jid] = { name: name || num(jid), messages: [], unread: 0, lastTs: 0 };
  else if (name && name !== num(jid)) chats[jid].name = name;
  return chats[jid];
}
const pretty = (jid) => (jid.endsWith("@g.us") ? "Group" : jid.endsWith("@lid") ? "Unknown " + num(jid).slice(-4) : "+" + num(jid));
function getName(jid) {
  if (names.custom[jid]) return names.custom[jid];
  if (jid.endsWith("@g.us") && names.groups[jid]) return names.groups[jid];
  const b = names.book[jid] || {}, c = chats[jid];
  if (b.n) return b.n;
  if (c?.name && c.name !== num(jid)) return c.name;
  if (b.p) return b.p;
  return pretty(jid);
}
const canon = (j) => { j = stripDev(j); return j.endsWith("@lid") && names.lid[j] ? names.lid[j] : j; };

// WhatsApp now hides phone numbers behind @lid ids. When we learn which number a @lid belongs to, merge them.
function learnMap(lid, pn) {
  lid = stripDev(lid); pn = stripDev(pn);
  if (!lid.endsWith("@lid") || !pn.endsWith("@s.whatsapp.net") || names.lid[lid] === pn) return;
  names.lid[lid] = pn;
  const a = chats[lid];
  if (a) {
    const b = ensureChat(pn);
    for (const m of a.messages) if (!b.messages.some((x) => x.id === m.id)) b.messages.push(m);
    b.messages.sort((x, y) => x.ts - y.ts);
    b.unread = (b.unread || 0) + (a.unread || 0);
    b.lastTs = Math.max(b.lastTs || 0, a.lastTs || 0);
    if (a.name && (!b.name || b.name === num(pn))) b.name = a.name;
    delete chats[lid];
  }
  if (names.book[lid]) { names.book[pn] = { ...names.book[lid], ...(names.book[pn] || {}) }; delete names.book[lid]; }
  if (names.custom[lid]) { names.custom[pn] ||= names.custom[lid]; delete names.custom[lid]; }
  saveSoon();
}
function learnContact(c) {
  if (!c) return;
  if (c.lid && c.phoneNumber) learnMap(c.lid, c.phoneNumber);
  const jid = canon(c.phoneNumber || c.id || "");
  if (!jid || skipJid(jid) || jid.endsWith("@g.us")) return;
  const b = names.book[jid] || {};
  if (c.name) b.n = c.name;
  if (c.notify) b.p = c.notify;
  if (b.n || b.p) names.book[jid] = b;
}
function learnPush(jid, push) {
  if (!push || jid.endsWith("@g.us")) return;
  const b = (names.book[jid] = names.book[jid] || {});
  b.p = push;
}

function unwrap(m) {
  if (!m) return null;
  return m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m.documentWithCaptionMessage?.message || m;
}
function extract(msg) {
  const m = unwrap(msg.message);
  if (!m) return null;
  let text = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || m.documentMessage?.caption || "";
  let kind = null, ext = "", fileName = "";
  if (m.imageMessage) { kind = "img"; ext = ".jpg"; text = text || "[Photo]"; }
  else if (m.stickerMessage) { kind = "img"; ext = ".webp"; text = "[Sticker]"; }
  else if (m.audioMessage) { kind = "audio"; text = m.audioMessage.ptt ? "[Voice note]" : "[Audio]"; }
  else if (m.videoMessage) { kind = "video"; ext = ".mp4"; text = text || "[Video]"; }
  else if (m.documentMessage) {
    kind = "doc"; fileName = cleanName(m.documentMessage.fileName);
    ext = (path.extname(fileName).toLowerCase().match(/^\.[a-z0-9]{1,5}$/) || [".bin"])[0];
    text = text || "[File] " + fileName;
  }
  if (!text) return null;
  const size = Number(m.imageMessage?.fileLength || m.stickerMessage?.fileLength || m.audioMessage?.fileLength || m.videoMessage?.fileLength || m.documentMessage?.fileLength || 0);
  return { text, kind, ext, fileName, size };
}
const run = (cmd, args) => new Promise((ok) => execFile(cmd, args, { timeout: 60000 }, (e) => ok(!e)));

async function saveMedia(msg, x, maxB = 12 * 1024 * 1024) {
  try {
    if (x.size > maxB) return null;
    const buf = await downloadMediaMessage(msg, "buffer", {}, { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage });
    const id = safeId(msg.key.id);
    if (x.kind === "audio") {
      const ogg = path.join(MEDIA_DIR, id + ".ogg"), mp3 = path.join(MEDIA_DIR, id + ".mp3");
      fs.writeFileSync(ogg, buf, { mode: 0o600 });
      if (await run("ffmpeg", ["-y", "-i", ogg, "-codec:a", "libmp3lame", "-q:a", "6", mp3])) { fs.unlinkSync(ogg); return id + ".mp3"; }
      return id + ".ogg";
    }
    fs.writeFileSync(path.join(MEDIA_DIR, id + x.ext), buf, { mode: 0o600 });
    if (x.ext === ".pdf") await makePreview(id + x.ext);
    return id + x.ext;
  } catch (e) { console.log("media skipped:", e.message); }
  return null;
}
// Picture of page 1 of a PDF (needs pdftoppm = Termux package "poppler"). The original PDF is never changed.
const previewName = (f) => f + ".preview.png";
async function makePreview(file) {
  try {
    const src = path.join(MEDIA_DIR, file), out = path.join(MEDIA_DIR, previewName(file));
    if (fs.existsSync(out)) return true;
    if (!/\.pdf$/i.test(file) || !fs.existsSync(src)) return false;
    const base = path.join(TMP_DIR, "pv" + crypto.randomBytes(4).toString("hex"));
    const ok = await run("pdftoppm", ["-png", "-r", "70", "-f", "1", "-l", "1", "-singlefile", src, base]);
    if (ok && fs.existsSync(base + ".png")) { fs.renameSync(base + ".png", out); return true; }
  } catch {}
  return false;
}

function rawOf(msg) { // small copy of the media details, so a file can be fetched again later (also old history files)
  try {
    const inner = unwrap(msg.message), copy = {};
    for (const k of Object.keys(inner || {})) {
      if (!/^(image|video|audio|document|sticker)Message$/.test(k)) continue;
      const { jpegThumbnail, thumbnail, thumbnailDirectPath, thumbnailSha256, thumbnailEncSha256, streamingSidecar, scansSidecar, scanLengths, midQualityFileSha256, ...rest } = inner[k];
      copy[k] = rest;
    }
    return JSON.stringify({ key: msg.key, message: copy }, BufferJSON.replacer);
  } catch { return undefined; }
}
function addMessage(jid, m) {
  const c = ensureChat(jid);
  if (c.messages.some((x) => x.id === m.id)) return false;
  c.messages.push(m);
  { const n = c.messages.length; if (n > 1 && c.messages[n - 2].ts > m.ts) c.messages.sort((a, b) => a.ts - b.ts); }
  if (c.messages.length > MAX_MSGS) c.messages.splice(0, c.messages.length - MAX_MSGS);
  if (m.ts > (c.lastTs || 0)) c.lastTs = m.ts;
  return true;
}
const mine = (text, extra = {}) => ({ fromMe: true, participant: "", rj: "", ts: Date.now(), text, mediaFile: null, mediaType: null, fileName: "", ...extra });

async function ingest(msg, live) {
  const rj = stripDev(msg.key?.remoteJid);
  if (skipJid(rj)) return;
  if (rj.endsWith("@lid")) {
    if (msg.key.remoteJidAlt) learnMap(rj, msg.key.remoteJidAlt);
    else if (!names.lid[rj] && !lidMiss.has(rj) && sock?.signalRepository?.lidMapping) {
      lidMiss.add(rj);
      try { const pn = await sock.signalRepository.lidMapping.getPNForLID(rj); if (pn) learnMap(rj, pn); } catch {}
    }
  }
  const jid = canon(rj);
  const rx = unwrap(msg.message)?.reactionMessage;
  if (rx) {
    const t = chats[jid]?.messages.find((m) => m.id === rx.key?.id);
    if (t) {
      t.reacts = t.reacts || {};
      const who = msg.key.fromMe ? "me" : (msg.key.participant || rj);
      if (rx.text) t.reacts[who] = rx.text; else delete t.reacts[who];
      saveSoon();
    }
    return;
  }
  const x = extract(msg);
  if (!x) return;
  const fromMe = !!msg.key.fromMe, isGroup = jid.endsWith("@g.us");
  const c = ensureChat(jid, !fromMe && !isGroup ? msg.pushName : null);
  if (!fromMe) learnPush(jid, msg.pushName);
  if (isGroup && sock && !names.groups[jid] && !groupAsked.has(jid)) {
    groupAsked.add(jid);
    try { const s = (await sock.groupMetadata(jid)).subject; if (s) { names.groups[jid] = s; c.name = s; } } catch {}
  }
  const mediaFile = live && x.kind && x.kind !== "video" ? await saveMedia(msg, x, AUTO_MB * 1048576) : null; // videos and big files only on demand (saves phone space)
  const who = isGroup && !fromMe && msg.pushName ? `[${msg.pushName}] ` : "";
  const added = addMessage(jid, {
    id: msg.key.id, fromMe, participant: msg.key.participant || "", rj, ts: toMs(msg.messageTimestamp),
    text: who + x.text, mediaFile, mediaType: mediaFile ? x.kind : null, kind: x.kind || null, raw: x.kind ? rawOf(msg) : undefined, fileName: x.fileName || "",
  });
  if (added && live && !fromMe) { chats[jid].unread = (chats[jid].unread || 0) + 1; notifySms(jid, chats[jid]); }
}

// Ask for ONE pairing code, only when the user is ready (prevents expired codes and rate-overlimit)
function pairRequest() {
  if (DEMO) return "Demo mode: nothing to link.";
  if (!PHONE) return "WA_NUM is missing in .env, cannot link.";
  if (isRegistered()) return "Already linked. If WhatsApp unlinked this device, run: bash reset-link.sh";
  if (Date.now() < pairBlockedUntil) return "WhatsApp recently refused pairing for this number. Wait at least 30 minutes (several hours is safer).";
  if (starting) return pairingCode ? "A code is already shown on the home page. Type it in WhatsApp." : "A pairing attempt is already running. Wait a minute, then try again.";
  pairingTried = false; pairingCode = ""; startWA();
  return "ok";
}
setInterval(() => { // pair.sh / wa-menu.sh create data/pair.now when the user is ready
  if (!fs.existsSync(F_TRIG)) return;
  try { fs.rmSync(F_TRIG, { force: true }); } catch {}
  const r = pairRequest(); if (r !== "ok") console.log("pair request:", r);
}, 1000);

async function startWA() {
  if (starting || DEMO) return;
  starting = true;
  try {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const v = await fetchLatestBaileysVersion().catch(() => ({}));
    const opts = { auth: state, logger: pino({ level: "silent" }), browser: FULL_HISTORY ? Browsers.macOS("Desktop") : ["Ubuntu", "Chrome", "20.0.04"], markOnlineOnConnect: false, syncFullHistory: FULL_HISTORY };
    if (v.version) opts.version = v.version;
    const s = makeWASocket(opts);
    sock = s;
    statusNote = "Connecting...";

    s.ev.on("creds.update", saveCreds);
    s.ev.on("connection.update", async ({ connection, qr, lastDisconnect }) => {
      if (qr && !s.authState.creds.registered && PHONE && !pairingTried) {
        pairingTried = true; lastCodeAt = Date.now();
        try {
          pairingCode = await s.requestPairingCode(PHONE);
          try { fs.writeFileSync(F_CODE, pairingCode, { mode: 0o600 }); } catch {}
          statusNote = "Waiting for you to type the code in WhatsApp";
          console.log("\n>>> WHATSAPP PAIRING CODE: " + pairingCode + " <<<");
          console.log(">>> Type it NOW in WhatsApp > Linked devices > Link a device > Link with phone number instead (valid about 1 minute)\n");
        } catch (e) {
          pairingCode = "";
          if (/rate|overlimit|429/i.test(e.message)) {
            pairBlockedUntil = Date.now() + 30 * 60000;
            statusNote = "WhatsApp refused: too many pairing requests for this number (rate-overlimit). Stop the app, wait several hours, then try ONCE.";
          } else statusNote = "Pairing error: " + e.message;
          console.log(statusNote);
          try { s.end(undefined); } catch {}
        }
      }
      if (connection === "open") {
        isConnected = true; pairingCode = ""; retryN = 0; statusNote = "Connected";
        { // safety: is the linked WhatsApp the SAME number as WA_NUM in .env?
          const li = String(s.user?.id || "").split(/[:@]/)[0].replace(/\D/g, "");
          mismatch = PHONE && li && li !== PHONE ? `WRONG ACCOUNT: this is linked to WhatsApp +${li}, but your number in .env is +${PHONE}. To use +${PHONE}: stop the app, run  bash reset-link.sh  and link again.` : "";
          if (mismatch) console.log("!!! " + mismatch);
        } try { fs.rmSync(F_CODE, { force: true }); } catch {}
        console.log("*** WhatsApp connected ***");
        try {
          const gs = await s.groupFetchAllParticipating();
          for (const id of Object.keys(gs)) { names.groups[id] = gs[id].subject; if (chats[id]) chats[id].name = gs[id].subject; }
          saveSoon();
        } catch {}
      }
      if (connection === "close") {
        isConnected = false;
        const code = lastDisconnect?.error?.output?.statusCode;
        statusNote = "Disconnected (" + (code || "?") + "), reconnecting...";
        starting = false;
        if (code === DisconnectReason.loggedOut) {
          fs.rmSync(AUTH_DIR, { recursive: true, force: true });
          mismatch = "";
          pairingTried = true; pairingCode = ""; // do not auto-request a new code
          statusNote = "WhatsApp was unlinked. To link again tap 'Get a new pairing code' (or restart the app).";
          return;
        }
        if (code === DisconnectReason.restartRequired) { setTimeout(startWA, 1000); return; } // normal step right after the code is accepted
        if (code === DisconnectReason.connectionReplaced) { // another copy is using this same WhatsApp link: do NOT fight it
          statusNote = "Another copy of this app is using the same WhatsApp link (replaced). Stop the other copy, then restart this one.";
          console.log(statusNote);
          return;
        }
        if (!s.authState.creds.registered) { // never finished linking: stop, do not keep asking WhatsApp
          pairingCode = "";
          if (Date.now() > pairBlockedUntil) statusNote = "Pairing window ended. Tap 'Get a new pairing code' (or restart the app) when you are ready to type it.";
          return;
        }
        const wait = Math.min(120000, 5000 * 2 ** Math.min(retryN++, 5)); // 5s,10s,20s... up to 2 min (gentle on WhatsApp)
        setTimeout(startWA, wait);
      }
    });
    const learnAll = (cs) => { for (const c of cs || []) learnContact(c); saveSoon(); };
    s.ev.on("contacts.upsert", learnAll);
    s.ev.on("contacts.update", learnAll);
    s.ev.on("lid-mapping.update", (m) => { if (m?.lid && m?.pn) learnMap(m.lid, m.pn); });
    s.ev.on("chats.upsert", (cs) => { for (const c of cs) if (!skipJid(c.id)) ensureChat(canon(c.id), c.name); saveSoon(); });
    s.ev.on("messaging-history.set", async ({ chats: hc, contacts: hct, messages: hm, lidPnMappings }) => {
      for (const m of lidPnMappings || []) learnMap(m.lid, m.pn);
      learnAll(hct);
      for (const c of hc || []) if (!skipJid(c.id)) ensureChat(canon(c.id), c.name);
      for (const m of hm || []) await ingest(m, false);
      saveSoon();
    });
    s.ev.on("messages.upsert", async ({ messages, type }) => {
      for (const m of messages) await ingest(m, type === "notify");
      saveSoon();
    });
  } catch (e) {
    console.log("start error:", e.message);
    starting = false;
    setTimeout(startWA, 8000);
  }
}

// delete old media / temp files
setInterval(() => {
  for (const [dir, hrs] of [[MEDIA_DIR, MEDIA_HOURS], [TMP_DIR, 1]]) {
    fs.readdir(dir, (err, files) => {
      if (err) return;
      for (const f of files) {
        const p = path.join(dir, f);
        try { if (Date.now() - fs.statSync(p).mtimeMs > hrs * 3600000) fs.unlinkSync(p); } catch {}
      }
    });
  }
}, 600000);

// ---------- demo mode (no WhatsApp needed) ----------
if (DEMO) {
  isConnected = true; statusNote = "DEMO MODE (fake data, nothing is sent)";
  const now = Date.now();
  sock = {
    sendMessage: async () => ({ key: { id: "D" + Date.now() } }),
    readMessages: async () => {}, onWhatsApp: async (j) => [{ jid: j, exists: true }], updateMediaMessage: async () => {},
  };
  chats["12345678901234@lid"] = { name: "12345678901234", unread: 1, lastTs: now - 5000, messages: [{ id: "L1", fromMe: false, participant: "", rj: "12345678901234@lid", ts: now - 5000, text: "Hello from a hidden-number contact", mediaFile: null, mediaType: null, fileName: "" }] };
  chats["971500000002@s.whatsapp.net"] = { name: "971500000002", unread: 0, lastTs: now - 60000, messages: [{ id: "M1", fromMe: false, participant: "", rj: "", ts: now - 60000, text: "See you at 5?\nBring the files", mediaFile: null, mediaType: null, fileName: "" }, { id: "M2", fromMe: true, participant: "", rj: "", ts: now - 30000, text: "OK", mediaFile: null, mediaType: null, fileName: "" }] };
  learnContact({ id: "12345678901234@lid", lid: "12345678901234@lid", phoneNumber: "971500000001@s.whatsapp.net", name: "Ahmed Ali" });
  learnContact({ id: "971500000002@s.whatsapp.net", name: "Sara Office", notify: "Sara" });
  chats["120363000000000001@g.us"] = { name: "120363000000000001", unread: 0, lastTs: now - 90000, messages: [] };
  names.groups["120363000000000001@g.us"] = "Family Group";
}

// ---------- web server ----------
const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'sha256-${KJS_HASH}' 'sha256-${TJS_HASH}'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'`);
  next();
});
app.use(express.urlencoded({ extended: false, limit: "100kb" }));
app.use((req, res, next) => { req.body ??= {}; const send = res.send.bind(res); res.send = (x) => send(typeof x === "string" && cookieOf(req, "wa_nb") === "0" ? x.replace(/<input id="nb"[^>]*>/, "") : x); next(); }); // Express 5: body is undefined when a form sends no data
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  console.error(e);
  res.status(500).send(page("Error", `<p class="warn">Something went wrong: ${esc(e.message || "")}</p><a href="/">Home</a>`));
});
const PIN_NUMERIC = /^[0-9]+$/.test(PASS);
const loginPage = (msg = "") => page("Login", `<div class="bar"><b>WhatsApp Keypad</b></div>${msg ? `<p class="warn">${esc(msg)}</p>` : ""}<form method="POST" action="/login">${PIN_NUMERIC ? "PIN" : "Passphrase"}:<br><input type="password" name="p" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"${PIN_NUMERIC ? ' inputmode="numeric"' : ""}><br><br><button type="submit">Enter</button></form>`);

app.get("/login", (req, res) => {
  if (isAuthed(req)) return res.redirect("/");
  const k = typeof req.query.k === "string" ? req.query.k.replace(/\s/g, "") : ""; // bookmark  /login?k=PIN  = one-press login
  if (k) {
    const ip = clientIp(req);
    if (!isLocked(ip) && !isLocked("global")) {
      if (sameStr(k, PASS)) { newSession(req, res); return res.redirect("/"); }
      addFail(ip, 5, 15); addFail("global", 12, 60);
    }
  }
  res.send(loginPage());
});
app.post("/login", async (req, res) => {
  const ip = clientIp(req);
  if (isLocked(ip) || isLocked("global")) return res.status(429).send(loginPage("Too many wrong tries. Locked, try again later (up to 1 hour)."));
  const given = typeof req.body.p === "string" ? req.body.p.replace(/\s/g, "") : ""; // ignore stray spaces from phone keyboards
  if (given && sameStr(given, PASS)) { newSession(req, res); return res.redirect("/"); }
  addFail(ip, 5, 15); addFail("global", 12, 60); // a short PIN is protected by strict lockouts
  console.log("Wrong login attempt from", ip);
  await new Promise((r) => setTimeout(r, 1200));
  res.status(401).send(loginPage("Wrong PIN."));
});
app.get("/logout", (req, res) => {
  const t = cookieOf(req, "wk");
  if (t) { delete sessions[sha(t)]; writeJson(F_SESS, sessions); }
  res.setHeader("Set-Cookie", "wk=; Path=/; Max-Age=0");
  res.redirect("/login");
});

app.get("/health", (req, res) => res.type("text").send(`ok wa=${isConnected ? "connected" : "offline"}`));
// everything below needs a valid session
app.use((req, res, next) => (isAuthed(req) ? next() : res.redirect("/login")));

const MIME = { ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav", ".amr": "audio/amr", ".mp4": "video/mp4", ".3gp": "video/3gpp", ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8", ".csv": "text/csv", ".zip": "application/zip", ".jpeg": "image/jpeg", ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".ppt": "application/vnd.ms-powerpoint", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
app.get("/media/:f", wrap(async (req, res) => {
  let f = path.basename(req.params.f), p = path.join(MEDIA_DIR, f);
  if (!fs.existsSync(p)) return res.status(404).send(page("Gone", "<div class='warn'>File expired.</div><div class='w'><a href='/'>Home</a></div>"));
  let ext = path.extname(f).toLowerCase();
  if (ext === ".ogg" && !req.query.dl && FFMPEG) { // Nokia players cannot play WhatsApp's ogg/opus: make an mp3 copy once
    const mp3 = p.replace(/\.ogg$/i, ".mp3");
    if (fs.existsSync(mp3) || await run("ffmpeg", ["-y", "-i", p, "-codec:a", "libmp3lame", "-q:a", "6", mp3])) { f = path.basename(mp3); p = mp3; ext = ".mp3"; }
  }
  if (ext === ".mp4" && req.query.small && FFMPEG && !req.query.dl) { // small 240p copy: plays on far more keypad phones and uses less data
    const sm = p.replace(/\.mp4$/i, ".small.mp4");
    if (fs.existsSync(sm) || await run("ffmpeg", ["-y", "-i", p, "-vf", "scale=-2:240", "-c:v", "libx264", "-profile:v", "baseline", "-level", "3.0", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "30", "-c:a", "aac", "-b:a", "48k", "-ac", "1", "-movflags", "+faststart", sm])) { f = path.basename(sm); p = sm; ext = ".mp4"; }
    else { try { fs.unlinkSync(sm); } catch {} }
  }
  const mt = MIME[ext];
  const viewable = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".mp3", ".ogg", ".mp4", ".pdf", ".txt"].includes(ext);
  if (BROWSER_CACHE && /\.(jpe?g|png|webp|gif)$/i.test(f)) res.setHeader("Cache-Control", "private, max-age=86400");
  if (mt && viewable && !req.query.dl) { res.setHeader("Content-Type", mt); return res.sendFile(p); }
  res.download(p, req.query.n ? cleanName(req.query.n) : f);
}));

app.get("/", (req, res) => {
  const s = String(req.query.s || "").trim().toLowerCase().slice(0, 40);
  const { list, hp, pages } = homeData(s, req.query.p);
  const totalUnread = Object.values(chats).reduce((a, c) => a + (c.unread || 0), 0);
  const rowMap = {}; list.forEach((jid, i) => { rowMap[String(11 + i)] = `/chat?jid=${q(jid)}`; });
  let h = `<div class="hd"><b class="t">WhatsApp${totalUnread ? ` (${totalUnread})` : ""}${isConnected ? "" : " OFFLINE"}</b> ${keysHtml(navKeys("home", { s, p: hp }), rowMap)}</div>`;
  if (mismatch) h += `<div class="warn"><b>${esc(mismatch)}</b></div>`;
  if (!isConnected) {
    const linked = isRegistered();
    h += `<div class="warn"><b>Status:</b> ${esc(statusNote)}<br>`;
    if (!PHONE) h += `WA_NUM is missing in .env, cannot link.`;
    else if (pairingCode) h += `Type this within 1 minute. Pairing code: <b>${esc(pairingCode)}</b><br>On your main phone: WhatsApp &gt; Linked devices &gt; Link a device &gt; Link with phone number instead.`;
    else if (!linked) h += `Number used for linking: +${esc(PHONE)} (must be the exact WhatsApp number).<br><form method="POST" action="/newcode"><button type="submit">Get a new pairing code</button></form><small>Open WhatsApp &gt; Linked devices &gt; Link a device &gt; Link with phone number instead FIRST, then tap the button and type the code quickly.</small>`;
    h += `</div>`;
  } else if (DEMO) h += `<div class="warn">${esc(statusNote)}</div>`;
  if (s) h += `<div class="w">Search: <b>${esc(s)}</b> - <a href="/">clear</a></div><hr>`;
  list.forEach((jid, i) => {
    const c = chats[jid], last = c.messages.at(-1), nm = getName(jid);
    h += `<div class="row${i % 2 ? " alt" : ""}"><a href="/chat?jid=${q(jid)}"><b>${11 + i}.</b> ${nameHtml(nm)}</a>${c.unread > 0 ? ` <span class="new">[${c.unread} new]</span>` : ""}<br>${last?.fromMe ? "You: " : ""}${prevHtml(last?.text || "")}<br><small>${last ? esc(fmtShort(last.ts)) : ""}</small></div><hr>`;
  });
  if (!list.length) h += `<div class="w">${s ? "No match." : "No chats yet. New messages and recent history appear here after linking."}</div>`;
  else if (!s && pages > 1) h += `<div class="w">Page ${hp + 1} of ${pages}. Press 8 = older, 9 = newer.</div>`;
  res.send(page((totalUnread ? `(${totalUnread}) ` : "") + "WhatsApp", h, refreshTag(req, 20)));
});

app.post("/newcode", (req, res) => {
  const back = (m) => res.send(page("Pairing", `<p class="warn">${esc(m)}</p><a href="/">Back</a>`));
  if (isConnected) return res.redirect("/");
  const r = pairRequest();
  if (r !== "ok") return back(r);
  setTimeout(() => res.redirect("/"), 4000);
});

app.get("/contacts", (req, res) => {
  const s = String(req.query.s || "").trim().toLowerCase().slice(0, 40), list = contactList(s);
  const rowMap = {}; list.slice(0, 30).forEach(([j], i) => { rowMap[String(11 + i)] = `/open?jid=${q(j)}`; });
  let h = `<div class="hd"><b class="t">Contacts (${list.length})</b><br>${keysHtml(navKeys("contacts", { top: list[0]?.[0] }), rowMap)}<form method="GET" action="/contacts"><input name="s" value="${esc(s)}" size="10" placeholder="name"> <button type="submit">Find</button></form></div>`;
  list.slice(0, 30).forEach(([j, n], i) => { h += `<div class="row${i % 2 ? " alt" : ""}"><a href="/open?jid=${q(j)}"><b>${11 + i}.</b> ${nameHtml(n)}</a><br><small>+${esc(num(j))}</small></div><hr>`; });
  if (list.length > 30) h += `<div class="w">Showing 30. Type a name above to narrow down.</div>`;
  if (!list.length) h += `<div class="w">No saved contacts synced yet. They arrive after linking; type a name or use New chat.</div>`;
  res.send(page("Contacts", h));
});
app.get("/open", (req, res) => {
  const jid = String(req.query.jid || "");
  if (!JID_OK.test(jid)) return res.redirect("/");
  ensureChat(jid, getName(jid)); saveSoon();
  res.redirect(`/chat?jid=${q(jid)}`);
});

app.post("/newchat", wrap(async (req, res) => {
  const clean = String(req.body.number || "").replace(/[^0-9]/g, "");
  if (clean.length < 8 || clean.length > 15) return res.redirect("/");
  let jid = `${clean}@s.whatsapp.net`;
  if (sock && isConnected) {
    try {
      const r = await sock.onWhatsApp(jid);
      if (r && r[0] && !r[0].exists) return res.send(page("Not found", `<p class="warn">That number is not on WhatsApp.</p><a href="/">Back</a>`));
      if (r && r[0]?.jid) jid = canon(r[0].jid);
    } catch {}
  }
  ensureChat(jid, clean); saveSoon();
  res.redirect(`/chat?jid=${q(jid)}`);
}));

const KINDS = [["all", "All"], ["img", "Photos"], ["audio", "Audio"], ["doc", "Docs"], ["video", "Videos"], ["link", "Links"]];
const hasLink = (t) => /(?:https?:\/\/|www\.)[^\s<>"']+/i.test(t || "");
function kindOf(m) {
  if (m.kind) return m.kind;
  if (m.mediaType) return m.mediaType;
  const t = m.text || "";
  if (/^\[(Photo|Sticker|Sent photo)\]/.test(t)) return "img";
  if (/^\[(Voice note|Audio|Sent voice note|Sent audio)\]/.test(t)) return "audio";
  if (/^\[(Video|Sent video)\]/.test(t)) return "video";
  if (/^\[(File|Sent file)\]/.test(t)) return "doc";
  return null;
}
const KIND_WORD = { img: "photo", audio: "audio", video: "video", doc: "file" };
function mediaBlock(m, jid) {
  const kd = kindOf(m), get = `/dl?jid=${q(jid)}&amp;id=${q(m.id)}`;
  const have = m.mediaFile && fs.existsSync(path.join(MEDIA_DIR, m.mediaFile));
  if (have) {
    const mf = q(m.mediaFile), nm = m.fileName || m.mediaFile;
    if (m.mediaType === "img") return `<a href="/media/${mf}"><img src="/media/${mf}" style="max-width:90%;width:220px;display:block;border:1px solid #999" alt="photo"></a><a href="/media/${mf}?dl=1&amp;n=${q(nm)}">[Download photo]</a><br>`;
    if (m.mediaType === "audio") return `<audio controls src="/media/${mf}"></audio><br><a href="/player?f=${mf}&amp;jid=${q(jid)}">[Play]</a> | <a href="/media/${mf}">[Play with phone player]</a> | <a href="/media/${mf}?dl=1&amp;n=${q(nm)}">[Download]</a><br>`;
    if (m.mediaType === "video") return `<a href="/player?f=${mf}&amp;jid=${q(jid)}">[Play video]</a> | <a href="/media/${mf}">[Original]</a> | <a href="/media/${mf}?dl=1&amp;n=${q(nm)}">[Download]</a><br>`;
    const pdf = /\.pdf$/i.test(m.mediaFile), isPic = /\.(jpe?g|png|webp|gif)$/i.test(m.mediaFile);
    let pv = "";
    if (isPic) pv = `<a href="/media/${mf}"><img src="/media/${mf}" style="max-width:90%;width:220px;display:block;border:1px solid #999" alt="picture"></a>`;
    else if (pdf) pv = fs.existsSync(path.join(MEDIA_DIR, previewName(m.mediaFile)))
      ? `<a href="/media/${mf}"><img src="/media/${q(previewName(m.mediaFile))}" style="max-width:90%;width:220px;display:block;border:1px solid #999" alt="PDF page 1"></a>`
      : `<a href="/preview/${mf}">[See page 1 as picture]</a><br>`;
    return `${pv}${pdf ? `<a href="/media/${mf}">[Open PDF]</a> | ` : ""}<a href="/media/${mf}?dl=1&amp;n=${q(nm)}">[Download original ${esc(m.fileName || "file")}]</a><br>`;
  }
  if (kd && kd !== "link") return `<a href="${get}${kd === "video" || kd === "audio" ? "&amp;play=1" : ""}">[${kd === "video" || kd === "audio" ? "Load and play" : "Get"} ${KIND_WORD[kd] || "file"}]</a>${m.mediaFile ? " <small>(old copy expired)</small>" : ""}<br>`;
  return "";
}
app.get("/chat", (req, res) => {
  const jid = String(req.query.jid || ""), c = chats[jid];
  if (!c) return res.redirect("/");
  const f = KINDS.some(([k]) => k === req.query.f) ? String(req.query.f) : "all";
  if (c.unread > 0) {
    if (READ_RECEIPTS && sock && isConnected) {
      const keys = c.messages.filter((m) => !m.fromMe).slice(-c.unread).map((m) => ({ remoteJid: m.rj || jid, id: m.id, fromMe: false, ...(m.participant ? { participant: m.participant } : {}) }));
      if (keys.length) Promise.resolve(sock.readMessages(keys)).catch(() => {});
    }
    c.unread = 0; saveSoon();
  }
  const j = q(jid), isGrp = jid.endsWith("@g.us");
  const list = (f === "all" ? c.messages : f === "link" ? c.messages.filter((m) => hasLink(m.text)) : c.messages.filter((m) => kindOf(m) === f)).slice().reverse();
  const PS = f === "all" ? 10 : 12, pages = Math.max(1, Math.ceil(list.length / PS));
  const p = Math.min(pages - 1, Math.max(0, Number(req.query.p) || 0));
  const shown = list.slice(p * PS, (p + 1) * PS);
  const kn = f !== "all" ? " - " + KINDS.find(([k]) => k === f)[1] : "";
  let h = `<div class="hd"><b class="t">${nameHtml(getName(jid), 16)}${isConnected ? "" : " (OFFLINE)"}${kn}</b><br>${keysHtml(navKeys("chat", { jid, f, p, pages }))}</div>`;
  if (!isConnected) h += `<div class="warn">Offline: ${esc(statusNote)}</div>`;
  h += `<div class="cb">`;
  if (!list.length) h += `<p>${f === "all" ? "No messages yet." : "Nothing of this kind saved in this chat yet."}</p>`;
  for (const m of shown) {
    const mo = `<a href="/msg?jid=${j}&amp;id=${q(m.id)}">Options</a>`;
    let who = m.fromMe ? "You" : esc(plainEmo(getName(jid)));
    let text = m.text;
    if (isGrp && !m.fromMe) { const g = text.match(/^\[([^\]]{1,40})\] /); if (g) { who = nameHtml(g[1], 14); text = text.slice(g[0].length); } }
    if (f === "link") {
      const links = (m.text.match(/(?:https?:\/\/|www\.)[^\s<>"']+/gi) || []).slice(0, 5);
      h += `<div class="msg"><div class="b ${m.fromMe ? "me" : "them"}"><b>${who}</b><br>${links.map((u) => `<a href="${esc(/^https?:/i.test(u) ? u : "https://" + u)}">${esc(u.length > 40 ? u.slice(0, 40) + "..." : u)}</a><br>`).join("")}<div class="tm2">${esc(fmtShort(m.ts))} - ${mo}</div></div></div>`;
      continue;
    }
    const body = rich(text) ?? emoHtml(linkify(nl(text)));
    h += `<div class="msg"><div class="b ${m.fromMe ? "me" : "them"}"><b>${who}</b><br>${body}<br>${mediaBlock(m, jid)}${reactsHtml(m.reacts)}<div class="tm2">${esc(fmtShort(m.ts))} - ${mo}</div></div></div>`;
  }
  h += `</div>`;
  if (pages > 1) h += `<div class="w">Page ${p + 1} of ${pages}. Press 8 = older, 9 = newer.</div>`;
  res.send(page(plainEmo(getName(jid)), h, refreshTag(req, 30)));
});

// fetch a file again from WhatsApp (old history files, or files cleaned up after MEDIA_HOURS)
app.get("/dl", wrap(async (req, res) => {
  const jid = String(req.query.jid || ""), id = String(req.query.id || ""), back = `/chat?jid=${q(jid)}`;
  const m = chats[jid]?.messages.find((x) => x.id === id);
  if (!m) return res.redirect("/");
  const say = (t) => res.send(page("Download", `<p class="warn">${esc(t)}</p><a href="${back}">Back</a>`));
  const go = (file, name) => res.redirect(req.query.play ? `/player?f=${q(file)}&jid=${q(String(req.query.jid || ""))}` : `/media/${q(file)}?dl=1${name ? "&n=" + q(name) : ""}`);
  if (m.mediaFile && fs.existsSync(path.join(MEDIA_DIR, m.mediaFile))) return go(m.mediaFile, m.fileName);
  if (!m.raw) return say("This file arrived before this version, so it cannot be fetched again. New files can.");
  if (!sock || !isConnected) return offline(res, back);
  let msg; try { msg = JSON.parse(m.raw, BufferJSON.reviver); } catch { return say("Cannot read this file's details."); }
  const x = extract(msg);
  if (!x || !x.kind) return say("This is not a downloadable file.");
  const file = await saveMedia(msg, x, 30 * 1024 * 1024);
  if (!file) return say("WhatsApp no longer has this file, or it is bigger than 30 MB.");
  m.mediaFile = file; m.mediaType = x.kind; if (x.fileName) m.fileName = x.fileName; saveSoon();
  go(file, m.fileName);
}));

app.get("/preview/:f", wrap(async (req, res) => {
  const f = path.basename(req.params.f);
  if (!/\.pdf$/i.test(f) || !(await makePreview(f))) return res.status(404).send(page("No preview", "<p class=\"warn\">Picture preview is not available for this file. Use [Open PDF] or [Download original].</p><a href=\"/\">Home</a>"));
  res.setHeader("Content-Type", "image/png");
  res.sendFile(path.join(MEDIA_DIR, previewName(f)));
}));

const offline = (res, back) => res.send(page("Offline", `<p class="warn">WhatsApp is not connected yet. Try again in a moment.</p><a href="${back}">Back</a>`));

app.post("/rename", (req, res) => {
  const jid = String(req.body.jid || ""), nn = String(req.body.newName || "").trim().slice(0, 40);
  if (chats[jid]) { if (nn) names.custom[jid] = nn; else delete names.custom[jid]; saveSoon(); }
  res.redirect(`/chat?jid=${q(jid)}`);
});

app.post("/send", wrap(async (req, res) => {
  const jid = String(req.body.jid || ""), text = String(req.body.text || "").trim();
  const back = `/chat?jid=${q(jid)}`;
  if (!JID_OK.test(jid)) return res.redirect("/");
  if (!text) return res.redirect(back);
  if (!sock || !isConnected) return offline(res, back);
  const rm = chats[jid]?.messages.find((x) => x.id === req.body.replyTo);
  const opts = rm ? { quoted: { key: { remoteJid: rm.rj || jid, fromMe: rm.fromMe, id: rm.id, ...(rm.participant ? { participant: rm.participant } : {}) }, message: { conversation: rm.text } } } : {};
  const sent = await sock.sendMessage(jid, { text }, opts);
  addMessage(jid, mine(text, { id: sent?.key?.id || String(Date.now()) }));
  saveSoon();
  res.redirect(back);
}));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE } });
const EXT_OF = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif" };
const EXT_BY_NAME = { ".jpg": ".jpg", ".jpeg": ".jpg", ".png": ".png", ".webp": ".webp", ".gif": ".gif" };
async function doSend(jid, kind, f, caption) { // f = { buffer, originalname, mimetype }
  const stamp = Date.now() + crypto.randomBytes(3).toString("hex");
  const ext0 = path.extname(f.originalname || "").toLowerCase();
  let content, label, local = null, type = null, fname = "";
  if (kind === "photo") {
    const ext = EXT_OF[f.mimetype] || EXT_BY_NAME[ext0];
    if (!ext) return { error: "That is not a JPG/PNG/WEBP picture. Choose 'Document' to send it as a file." };
    content = { image: f.buffer, ...(caption ? { caption } : {}) };
    label = caption || "[Sent photo]"; local = stamp + ext; type = "img";
    fs.writeFileSync(path.join(MEDIA_DIR, local), f.buffer, { mode: 0o600 });
  } else if (kind === "video") {
    if (ext0 !== ".mp4" && f.mimetype !== "video/mp4") return { error: "Only MP4 videos can be sent as video. Choose 'Document' for other types." };
    content = { video: f.buffer, ...(caption ? { caption } : {}) };
    label = caption || "[Sent video]"; local = stamp + ".mp4"; type = "video";
    fs.writeFileSync(path.join(MEDIA_DIR, local), f.buffer, { mode: 0o600 });
  } else if (kind === "voice" || kind === "audio") {
    const inp = path.join(TMP_DIR, stamp + ".in"), out = path.join(TMP_DIR, stamp + ".ogg");
    let ok = false;
    if (kind === "voice") {
      fs.writeFileSync(inp, f.buffer, { mode: 0o600 });
      ok = await run("ffmpeg", ["-y", "-i", inp, "-vn", "-c:a", "libopus", "-b:a", "32k", "-ar", "48000", "-ac", "1", "-f", "ogg", out]);
    }
    if (ok) {
      const buf = fs.readFileSync(out);
      content = { audio: buf, mimetype: "audio/ogg; codecs=opus", ptt: true };
      local = stamp + ".ogg"; fs.writeFileSync(path.join(MEDIA_DIR, local), buf, { mode: 0o600 });
    } else {
      content = { audio: f.buffer, mimetype: f.mimetype || "audio/mpeg" }; // no ffmpeg / audio-file mode: sent as an audio file
      local = stamp + ".mp3"; fs.writeFileSync(path.join(MEDIA_DIR, local), f.buffer, { mode: 0o600 });
    }
    for (const p of [inp, out]) try { fs.unlinkSync(p); } catch {}
    label = ok ? "[Sent voice note]" : "[Sent audio]"; type = "audio";
  } else {
    fname = cleanName(f.originalname);
    content = { document: f.buffer, fileName: fname, mimetype: f.mimetype || "application/octet-stream", ...(caption ? { caption } : {}) };
    const ext = (path.extname(fname).toLowerCase().match(/^\.[a-z0-9]{1,5}$/) || [".bin"])[0];
    local = stamp + ext; type = "doc"; label = "[Sent file] " + fname + (caption ? "\n" + caption : "");
    fs.writeFileSync(path.join(MEDIA_DIR, local), f.buffer, { mode: 0o600 });
    if (ext === ".pdf") await makePreview(local);
  }
  const sent = await sock.sendMessage(jid, content);
  addMessage(jid, mine(label, { id: sent?.key?.id || stamp, mediaFile: local, mediaType: type, kind: type, fileName: fname }));
  saveSoon();
  return {};
}
// upload diary (data/upload.log): shows whether a keypad upload reached this phone, how many bytes, and how long it took
app.use("/sendfile", (req, res, next) => {
  const t0 = Date.now(), lf = path.join(DATA, "upload.log");
  const w = (s) => { try { fs.appendFileSync(lf, new Date().toISOString().slice(11, 19) + " " + s + "\n"); } catch {} };
  w(`START length=${req.headers["content-length"] || "?"} type=${String(req.headers["content-type"] || "").slice(0, 70)} ua=${String(req.headers["user-agent"] || "").slice(0, 60)} te=${req.headers["transfer-encoding"] || "-"} expect=${req.headers.expect || "-"}`);
  res.on("finish", () => w(`DONE status=${res.statusCode} bytes_in=${req.socket.bytesRead} ${Date.now() - t0}ms`));
  req.on("aborted", () => w(`ABORTED after ${Date.now() - t0}ms, bytes_in=${req.socket.bytesRead} (the browser/proxy stopped sending)`));
  req.on("error", (e) => w(`ERROR ${e.message}`));
  try { const sz = fs.statSync(lf).size; if (sz > 100000) fs.truncateSync(lf, 0); } catch {}
  next();
});
app.post("/sendfile", (req, res, next) => { const ct = String(req.headers["content-type"] || ""); if (ct.includes(",")) req.headers["content-type"] = ct.split(",")[0].trim(); next(); }, upload.single("file"), wrap(async (req, res) => {
  const jid = String(req.query.jid || ""), back = `/chat?jid=${q(jid)}`;
  if (!JID_OK.test(jid)) return res.redirect("/");
  const bad = (m) => res.send(page("Cannot send", `<p class="warn">${esc(m)}</p><a href="${back}">Back</a>`));
  const f = req.file, kind = String(req.body.kind || "photo"), caption = String(req.body.caption || "").trim().slice(0, 500);
  if (!f) return bad(`No file arrived. Your browser sent: ${req.headers["content-type"] || "nothing"} (${req.headers["content-length"] || 0} bytes). A file upload must be multipart/form-data with the file inside. Choose the file again and press Send once. If this repeats, your browser cannot upload files: use "Android folder" on the Attach page.`);
  if (!sock || !isConnected) return offline(res, back);
  const id = startJob(() => doSend(jid, kind, f, caption), `${f.originalname} (${Math.max(1, Math.round(f.size / 1024))} KB)`);
  res.redirect(`/job?id=${id}&jid=${q(jid)}`);
}));

// Send a file that is already on the Termux phone (works from keypad phones that have no file picker)
const OUT_OK = (n) => typeof n === "string" && n.length > 0 && n.length <= 150 && n === path.basename(n) && !n.startsWith(".") && !/[\0\/\\]/.test(n);
app.get("/outbox", (req, res) => {
  const jid = String(req.query.jid || "");
  if (!chats[jid]) return res.redirect("/");
  const J = q(jid);
  let h = hdr("Android folder", "outbox", { jid }, req) + `<div class="w">Files in the <b>Android phone's Download folder</b> (not the Nokia). To add one: save it there, then press 2.`;
  OUT_DIRS.forEach((dir, di) => {
    let files = [], err = false;
    try { files = fs.readdirSync(dir).filter(OUT_OK).map((n) => { try { const st = fs.statSync(path.join(dir, n)); return st.isFile() ? { n, size: st.size, t: st.mtimeMs } : null; } catch { return null; } }).filter(Boolean).sort((a, b) => b.t - a.t).slice(0, 20); } catch { err = true; }
    h += `<p><small>Folder: <b>${esc(dir)}</b></small></p>`;
    if (err) h += `<div class="warn">Cannot read this folder. On the Android phone run in Termux: <b>termux-setup-storage</b> and tap Allow.</div>`;
    else if (!files.length) h += `<p>No files here yet.</p>`;
    for (const f of files) {
      const e = path.extname(f.n).toLowerCase(), isImg = !!EXT_BY_NAME[e], isAud = [".mp3", ".ogg", ".m4a", ".wav", ".opus", ".aac", ".amr"].includes(e), isVid = e === ".mp4";
      const opts = isImg ? [["photo", "As photo"], ["doc", "As file (original)"]] : isAud ? [["voice", "As voice note"], ["audio", "As audio file"], ["doc", "As file (original)"]] : isVid ? [["video", "As video"], ["doc", "As file (original)"]] : [["doc", "As file (original)"]];
      const pick = opts.length > 1 ? `<select name="kind">${opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select> ` : `<input type="hidden" name="kind" value="doc">`;
      h += `<form method="POST" action="/sendout" class="box"><input type="hidden" name="jid" value="${esc(jid)}"><input type="hidden" name="d" value="${di}"><input type="hidden" name="name" value="${esc(f.n)}"><b>${esc(f.n)}</b> <small>${Math.max(1, Math.round(f.size / 1024))} KB, ${esc(fmtShort(f.t))}</small><br><input name="caption" placeholder="Caption (optional)" size="16"><br>${pick}<button type="submit">Send</button></form>`;
    }
  });
  h += `</div>`;
  res.send(page("Send file", h));
});
app.post("/sendout", wrap(async (req, res) => {
  const jid = String(req.body.jid || ""), name = String(req.body.name || ""), kind = String(req.body.kind || "doc"), caption = String(req.body.caption || "").trim().slice(0, 500);
  const dir = OUT_DIRS[Number(req.body.d) || 0] || OUT_DIRS[0];
  const back = `/outbox?jid=${q(jid)}`;
  if (!JID_OK.test(jid) || !OUT_OK(name)) return res.redirect("/");
  const bad = (m) => res.send(page("Cannot send", `<div class="warn">${esc(m)}</div><div class="w"><a href="${back}">Back</a></div>`));
  const p = path.join(dir, name);
  let st; try { st = fs.statSync(p); } catch (e) { return bad(hint(e)); }
  if (!st.isFile()) return bad("Not a file.");
  if (st.size > MAX_FILE) return bad("File too big (max 16 MB).");
  if (!sock || !isConnected) return offline(res, back);
  const ext = path.extname(name).toLowerCase();
  const id = startJob(async () => doSend(jid, kind, { buffer: await fs.promises.readFile(p), originalname: name, mimetype: MIME[ext] || "application/octet-stream" }, caption), `${name} (${Math.max(1, Math.round(st.size / 1024))} KB)`);
  res.redirect(`/job?id=${id}&jid=${q(jid)}`);
}));

const REACTS = [["\u{1F44D}", "Like"], ["\u2764\uFE0F", "Love"], ["\u{1F602}", "Haha"], ["\u{1F62E}", "Wow"], ["\u{1F622}", "Sad"], ["\u{1F64F}", "Thanks"]];
app.get("/react", (req, res) => {
  const jid = String(req.query.jid || ""), id = String(req.query.id || "");
  const m = chats[jid]?.messages.find((x) => x.id === id);
  if (!m) return res.redirect("/");
  const hid = `<input type="hidden" name="jid" value="${esc(jid)}"><input type="hidden" name="id" value="${esc(id)}">`;
  let h = `<div class="hd"><div class="t">React</div>${keysHtml([[1, "Back", `/chat?jid=${q(jid)}`]])}</div><div class="w"><div class="box"><small>${esc(m.text.slice(0, 50))}</small></div>`;
  for (const [e, name] of REACTS) h += `<form method="POST" action="/react" class="box">${hid}<input type="hidden" name="e" value="${esc(e)}">${emoImg(e, 24)} <button type="submit">${name}</button></form>`;
  h += `<form method="POST" action="/react" class="box">${hid}<input type="hidden" name="e" value=""><button type="submit">Remove my reaction</button></form></div>`;
  res.send(page("React", h));
});
app.post("/react", wrap(async (req, res) => {
  const jid = String(req.body.jid || ""), id = String(req.body.id || ""), e = String(req.body.e || "");
  const back = `/chat?jid=${q(jid)}`, m = chats[jid]?.messages.find((x) => x.id === id);
  if (!m || (e && !REACTS.some((r) => r[0] === e))) return res.redirect("/");
  if (!sock || !isConnected) return offline(res, back);
  await sock.sendMessage(jid, { react: { text: e, key: { remoteJid: m.rj || jid, fromMe: m.fromMe, id: m.id, ...(m.participant ? { participant: m.participant } : {}) } } });
  m.reacts = m.reacts || {};
  if (e) m.reacts.me = e; else delete m.reacts.me;
  saveSoon();
  res.redirect(back);
}));

app.get("/del", (req, res) => {
  const jid = String(req.query.jid || ""), id = String(req.query.id || "");
  const m = chats[jid]?.messages.find((x) => x.id === id && x.fromMe);
  if (!m) return res.redirect("/");
  res.send(page("Delete?", `<div class="bar"><b>Delete for everyone?</b></div><p>${nl(m.text.slice(0, 80))}</p><form method="POST" action="/del"><input type="hidden" name="jid" value="${esc(jid)}"><input type="hidden" name="id" value="${esc(id)}"><button type="submit">Yes, delete</button></form><p><a href="/chat?jid=${q(jid)}">Cancel</a></p>`));
});
app.post("/del", wrap(async (req, res) => {
  const jid = String(req.body.jid || ""), id = String(req.body.id || "");
  const c = chats[jid], i = c ? c.messages.findIndex((x) => x.id === id && x.fromMe) : -1;
  if (i < 0) return res.redirect("/");
  if (!sock || !isConnected) return offline(res, `/chat?jid=${q(jid)}`);
  try { await sock.sendMessage(jid, { delete: { remoteJid: c.messages[i].rj || jid, fromMe: true, id } }); } catch (e) { console.log("delete failed", e.message); }
  c.messages.splice(i, 1); saveSoon();
  res.redirect(`/chat?jid=${q(jid)}`);
}));

app.get("/fwd", (req, res) => {
  const from = String(req.query.from || ""), id = String(req.query.id || "");
  let h = `<div class="bar"><b>Forward to:</b></div>`;
  Object.keys(chats).sort((a, b) => (chats[b].lastTs || 0) - (chats[a].lastTs || 0)).slice(0, 40).forEach((t) => {
    h += `<form method="POST" action="/fwd" style="margin:3px 0"><input type="hidden" name="from" value="${esc(from)}"><input type="hidden" name="id" value="${esc(id)}"><input type="hidden" name="to" value="${esc(t)}"><button type="submit">${esc(getName(t))}</button></form>`;
  });
  res.send(page("Forward", h + `<p><a href="/chat?jid=${q(from)}">Cancel</a></p>`));
});
app.post("/fwd", wrap(async (req, res) => {
  const from = String(req.body.from || ""), to = String(req.body.to || ""), id = String(req.body.id || "");
  const m = chats[from]?.messages.find((x) => x.id === id);
  if (!m || !JID_OK.test(to)) return res.redirect("/");
  if (!sock || !isConnected) return offline(res, `/chat?jid=${q(from)}`);
  const plain = m.text.replace(/^\[[^\]]+\] /, "");
  const file = m.mediaFile ? path.join(MEDIA_DIR, path.basename(m.mediaFile)) : null;
  const generic = /^\[(Photo|Sticker|Video|Sent photo|Voice note|Audio|Sent voice note|Sent audio)\]$|^\[(File|Sent file)\] /.test(plain);
  const cap = generic ? undefined : plain;
  let content = { text: plain };
  if (file && fs.existsSync(file)) {
    const buf = fs.readFileSync(file);
    if (m.mediaType === "img") content = { image: buf, caption: cap };
    else if (m.mediaType === "video") content = { video: buf, caption: cap };
    else if (m.mediaType === "audio") content = { audio: buf, mimetype: file.endsWith(".mp3") ? "audio/mpeg" : "audio/ogg; codecs=opus", ptt: file.endsWith(".ogg") };
    else if (m.mediaType === "doc") content = { document: buf, fileName: m.fileName || "file", mimetype: "application/octet-stream", caption: cap };
  }
  const sent = await sock.sendMessage(to, content);
  addMessage(to, mine(plain, { id: sent?.key?.id || String(Date.now()), mediaFile: m.mediaFile, mediaType: m.mediaType, fileName: m.fileName }));
  saveSoon();
  res.redirect(`/chat?jid=${q(to)}`);
}));

// ================= v4 additions =================
// Number keys: the "Key" box on every page sends the typed number here
app.get("/go", (req, res) => {
  const Q = req.query, c = String(Q.c || ""), k = String(Q.k || "").replace(/\D/g, ""), self = safeBack(Q.self);
  if (!k) return res.redirect(self);
  const o = { jid: String(Q.jid || ""), f: String(Q.f || "all"), p: Number(Q.p) || 0, pages: Number(Q.pages) || 1, s: String(Q.s || "").slice(0, 40), id: String(Q.id || ""), mine: Q.mine === "1", t: String(Q.t || ""), l: String(Q.l || ""), back: safeBack(Q.back), auto: cookieOf(req, "wa_auto") === "1" };
  const n = Number(k);
  let url = null;
  if (n >= 11 && c === "home") { const j = homeData(o.s, o.p).list[n - 11]; if (j) url = `/chat?jid=${q(j)}`; }
  else if (n >= 11 && c === "contacts") { const x = contactList(o.s)[n - 11]; if (x) url = `/open?jid=${q(x[0])}`; }
  else { const hit = navKeys(c, o).find(([x]) => x === n); url = hit && hit[2]; }
  res.redirect(url || self);
});

const listPage = (title, c, o, req, note) => page(title, hdr(title, c, o, req) + `<div class="w">${note}</div>`);
app.get("/tools", (req, res) => res.send(listPage("Chat", "tools", {}, req, "Choose a number. Search and Find look through your chats; Contacts shows saved names.")));
app.get("/more", (req, res) => res.send(listPage("More", "more", {}, req, "News headlines, the AI assistant, auto-refresh setting and Logout.")));
app.get("/filter", (req, res) => {
  const jid = String(req.query.jid || ""), c = chats[jid]; if (!c) return res.redirect("/");
  const counts = { img: 0, audio: 0, doc: 0, video: 0, link: 0 };
  for (const m of c.messages) { const k = kindOf(m); if (k && counts[k] !== undefined) counts[k]++; if (hasLink(m.text)) counts.link++; }
  res.send(listPage("Show in " + plainEmo(getName(jid)), "filter", { jid, counts }, req, "Choose what to show in this chat."));
});
app.get("/cmore", (req, res) => {
  const jid = String(req.query.jid || ""); if (!chats[jid]) return res.redirect("/");
  res.send(listPage("More for " + plainEmo(getName(jid)), "cmore", { jid }, req, ""));
});

// text pictures (Tamil, Malayalam, Hindi...): fonts are downloaded once, pictures are kept on this phone
const TXT_DIR = path.join(DATA, "txt"), FONT_DIR = path.join(DATA, "fonts");
for (const d of [TXT_DIR, FONT_DIR]) try { fs.mkdirSync(d, { recursive: true }); } catch {}
const FONT_BASE = "https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/";
async function fontFile(name) {
  const p = path.join(FONT_DIR, name + "-Regular.ttf");
  if (fs.existsSync(p)) return p;
  try {
    const r = await fetch(`${FONT_BASE}${name}/hinted/ttf/${name}-Regular.ttf`, { signal: AbortSignal.timeout(40000) });
    if (r.ok) { fs.writeFileSync(p, Buffer.from(await r.arrayBuffer())); return p; }
  } catch {}
  return null;
}
function wrapText(t, max) {
  const out = []; let cur = "";
  for (let w of t.split(/\s+/).filter(Boolean)) {
    while ([...w].length > max) { if (cur) { out.push(cur); cur = ""; } out.push([...w].slice(0, max).join("")); w = [...w].slice(max).join(""); }
    if (cur && [...cur + " " + w].length > max) { out.push(cur); cur = w; } else cur = cur ? cur + " " + w : w;
  }
  if (cur) out.push(cur);
  return out.length ? out : [""];
}
const xmlEsc = (x) => x.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
app.get("/t/:f", async (req, res) => {
  const f = String(req.params.f);
  if (!/^[0-9a-f]{16}\.png$/.test(f)) return res.status(404).end();
  if (BROWSER_CACHE) res.setHeader("Cache-Control", "private, max-age=31536000");
  const p = path.join(TXT_DIR, f);
  if (fs.existsSync(p)) return res.type("png").sendFile(p);
  const e = txtReg.get(f.slice(0, 16));
  if (!e || !ResvgClass) return res.status(404).end();
  const need = SCRIPTS.filter(([re]) => re.test(e.text)), files = [], fams = ["Noto Sans"];
  const base = await fontFile("NotoSans"); if (base) files.push(base);
  for (const [, name, fam] of need) { const ff = await fontFile(name); if (ff) { files.push(ff); fams.push(fam); } }
  if (files.length < 2) return res.status(404).end();
  const lines = wrapText(e.text, Math.max(8, Math.floor(e.w / (e.size * 0.62)))), lh = Math.round(e.size * 1.55), H = lines.length * lh + 6;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${e.w}" height="${H}">` + lines.map((l, i) => `<text x="2" y="${Math.round(e.size * 1.15) + i * lh}" font-family="${fams.join(", ")}" font-size="${e.size}" fill="#000">${xmlEsc(l)}</text>`).join("") + `</svg>`;
  try {
    const png = new ResvgClass(svg, { font: { fontFiles: files, loadSystemFonts: false, defaultFontFamily: "Noto Sans" }, background: "#ffffff" }).render().asPng();
    fs.writeFileSync(p, png); return res.type("png").send(png);
  } catch (er) { console.log("text picture failed:", er.message); return res.status(404).end(); }
});

app.get("/attach", (req, res) => {
  const jid = String(req.query.jid || ""); if (!chats[jid]) return res.redirect("/");
  const J = q(jid);
  res.send(page("Attach", hdr("Attach to " + plainEmo(getName(jid)), "attach", { jid }, req) + `<div class="w"><form method="POST" action="/sendfile?jid=${J}" enctype="multipart/form-data" class="box"><b>1. Choose a file from THIS phone:</b><br><input type="file" name="file"><br><b>2. Send as:</b><br><select name="kind"><option value="doc">File / PDF / document (original)</option><option value="photo">Photo</option><option value="voice">Voice note (audio file)</option><option value="video">Video (MP4)</option></select><br><input name="caption" size="16" placeholder="Caption (optional)"><br><b>3.</b> <button type="submit">Send</button></form><small>Max 16 MB. After Send you will see "Received" (the file reached the app), then "Sent". If you see "NOT sent" or "No file arrived", the page tells you why.</small></div>`));
});

app.get("/test", (req, res) => {
  const ua = String(req.headers["user-agent"] || "unknown");
  res.send(page("Phone test", `<div class="hd"><b class="t">Phone test</b><br><a href="/more">Back</a></div><div class="w"><div class="box"><b>1. Scripts:</b> <span id="s">NO (scripts do not run in this browser, so number keys cannot work)</span></div><div class="box"><b>2. Press any key on the keypad:</b><br>Last key: <span id="k">nothing yet</span></div><div class="box"><b>3. Audio test:</b> a 2 second beep.<br><a href="/player?f=beep-test.mp3">[Play beep in player]</a><br><a href="/testaudio.mp3">[Beep as plain file]</a><br><audio controls src="/testaudio.mp3"></audio></div><div class="box"><small>Your browser says: ${esc(ua)}</small></div></div><script>${TJS}</script>`));
});
app.get("/testaudio.mp3", wrap(async (req, res) => {
  const p = path.join(TMP_DIR, "beep-test.mp3");
  if (!fs.existsSync(p) && !(FFMPEG && await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=frequency=600:duration=2", "-codec:a", "libmp3lame", "-q:a", "6", p]))) return res.status(404).send("ffmpeg is missing: pkg install ffmpeg");
  res.setHeader("Content-Type", "audio/mpeg"); res.sendFile(p);
}));

// ---------- player page: audio/video open INSIDE a web page (a raw .mp3/.mp4 link makes many keypad browsers offer "save") ----------
app.get("/player", wrap(async (req, res) => {
  const f = path.basename(String(req.query.f || "")), jid = String(req.query.jid || ""), back = chats[jid] ? `/chat?jid=${q(jid)}` : "/";
  if (f === "beep-test.mp3" && !fs.existsSync(path.join(MEDIA_DIR, f)) && FFMPEG) await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=frequency=600:duration=2", "-codec:a", "libmp3lame", "-q:a", "6", path.join(MEDIA_DIR, f)]);
  if (!f || !fs.existsSync(path.join(MEDIA_DIR, f))) return res.status(404).send(page("Gone", `<div class="warn">File expired.</div><div class="w"><a href="${back}">Back</a></div>`));
  const ext = path.extname(f).toLowerCase(), vid = ext === ".mp4" || ext === ".3gp";
  const src = `/media/${q(f)}` + (vid ? "?small=1" : "");
  const el = vid ? `<video controls autoplay playsinline width="220" src="${src}"></video>` : `<audio controls autoplay src="${src}"></audio>`;
  res.send(page("Play", `<div class="hd"><b class="t">${vid ? "Video" : "Audio"}</b><br>${keysHtml([[1, "Back", back], [2, "Play again", `/player?f=${q(f)}&jid=${q(jid)}`]])}</div><div class="w">${el}<div class="box">${vid ? "The first play of a video can take up to a minute while a small copy is made. " : ""}Press OK on the player to play or pause.<br>${vid ? "" : `<a href="/media/${q(f)}">[No player shown? Play with the phone player]</a><br>`}<a href="/media/${q(f)}?dl=1">[Save to phone]</a>${vid ? ` | <a href="/media/${q(f)}">[Original file]</a>` : ""}</div></div>`));
}));

// ---------- health (no login, no private data): used by the Termux watchdog ----------
// ---------- self-heal inside the app: if WhatsApp stays offline although the internet is back, reconnect ----------
let offlineSince = 0;
setInterval(() => {
  if (DEMO) return;
  if (isConnected) { offlineSince = 0; return; }
  if (!isRegistered() || /replaced|unlinked|Pairing|pairing|rate-overlimit/.test(statusNote)) return;
  if (!offlineSince) { offlineSince = Date.now(); return; }
  if (Date.now() - offlineSince > 6 * 60000 && !starting) {
    console.log("watchdog: offline for 6 minutes, reconnecting WhatsApp");
    offlineSince = Date.now(); try { sock?.end(undefined); } catch {} setTimeout(startWA, 1500);
  }
}, 60000);
app.get("/nb", (req, res) => { // turn the number box on/off (cookie)
  res.setHeader("Set-Cookie", `wa_nb=${req.query.v === "0" ? 0 : 1}; Path=/; Max-Age=31536000; SameSite=Lax`);
  res.redirect(safeBack(req.query.r));
});
app.get("/search", (req, res) => res.send(page("Search", hdr("Search chats", "back", { back: "/" }, req) + `<div class="w"><form method="GET" action="/">Search: <input name="s" size="12"> <button type="submit">Find</button></form></div>`)));
app.get("/newchat", (req, res) => res.send(page("New chat", hdr("New chat", "back", { back: "/" }, req) + `<div class="w"><form method="POST" action="/newchat">Number with country code, digits only:<br><input name="number" size="14" inputmode="numeric" placeholder="971501234567"> <button type="submit">Open</button></form></div>`)));
app.get("/rename", (req, res) => {
  const jid = String(req.query.jid || ""); if (!chats[jid]) return res.redirect("/");
  const b = `/chat?jid=${q(jid)}`;
  res.send(page("Save name", hdr("Save name", "back", { back: b }, req) + `<div class="w"><form method="POST" action="/rename" class="box"><input type="hidden" name="jid" value="${esc(jid)}">Name for ${esc(num(jid))}:<br><input name="newName" class="big" value="${esc(names.custom[jid] || "")}"><br><button type="submit">Save</button></form></div>`));
});
app.get("/msg", (req, res) => {
  const jid = String(req.query.jid || ""), id = String(req.query.id || "");
  const m = chats[jid]?.messages.find((x) => x.id === id);
  if (!m) return res.redirect("/");
  res.send(page("Message", hdr("Message options", "msg", { jid, id, mine: m.fromMe ? "1" : "" }, req) + `<div class="w"><div class="box">${rich(m.text.slice(0, 200)) ?? emoHtml(nl(m.text.slice(0, 200)))}</div></div>`));
});
app.get("/compose", (req, res) => {
  const jid = String(req.query.jid || ""), c = chats[jid]; if (!c) return res.redirect("/");
  const J = q(jid), b = `/chat?jid=${J}`, rm = c.messages.find((x) => x.id === String(req.query.replyTo || ""));
  let h = hdr("Message to " + getName(jid), "back", { back: b }, req) + `<div class="w"><form method="POST" action="/send" class="box"><input type="hidden" name="jid" value="${esc(jid)}">`;
  if (rm) h += `<input type="hidden" name="replyTo" value="${esc(rm.id)}"><small>Replying to: ${esc(rm.text.slice(0, 50))}</small><br>`;
  h += `<textarea class="big" name="text" rows="4" placeholder="Type message"></textarea><br><button type="submit">Send</button></form><div class="box"><small>Quick:</small> `;
  for (const t of QUICK) h += `<form method="POST" action="/send" class="q"><input type="hidden" name="jid" value="${esc(jid)}"><input type="hidden" name="text" value="${esc(t)}">${rm ? `<input type="hidden" name="replyTo" value="${esc(rm.id)}">` : ""}<button type="submit">${esc(t)}</button></form> `;
  res.send(page("Type", h + `</div></div>`)); // no auto-refresh here, so your typing is never lost
});
app.get("/quick", (req, res) => {
  const jid = String(req.query.jid || ""); if (!chats[jid]) return res.redirect("/");
  const pick = Number(req.query.pick) || 0;
  let h = hdr("Quick reply", "quick", { jid }, req) + `<div class="w">`;
  if (pick >= 1 && pick <= QUICK.length) h += `<form method="POST" action="/send" class="box"><input type="hidden" name="jid" value="${esc(jid)}"><input type="hidden" name="text" value="${esc(QUICK[pick - 1])}">Send to ${esc(getName(jid))}: <b>${esc(QUICK[pick - 1])}</b><br><button type="submit">Send</button></form>`;
  else QUICK.forEach((t, i) => { h += `<div class="box"><b>${i + 1}</b> ${esc(t)}</div>`; });
  res.send(page("Quick reply", h + `<small>Press the number key, then Send.</small></div>`));
});
app.get("/job", (req, res) => {
  const j = jobs[String(req.query.id || "")], jid = String(req.query.jid || ""), back = `/chat?jid=${q(jid)}`;
  let h = `<div class="hd"><div class="t">Sending</div>${keysHtml([[1, "Back to chat", back]])}</div><div class="w">`, head = "";
  if (!j) h += `<div class="warn">Nothing to show (it may be old). <a href="${back}">Back</a></div>`;
  else if (j.state === "run") { head = `<meta http-equiv="refresh" content="3">`; h += `<div class="box"><b>Received.</b>${j.label ? "<br>" + esc(j.label) : ""}<br>Sending to WhatsApp... please wait (big files can take a minute). This page updates itself.</div>`; }
  else if (j.state === "ok") { head = `<meta http-equiv="refresh" content="2;url=${esc(back)}">`; h += `<div class="box"><b>Sent.</b>${j.label ? "<br>" + esc(j.label) : ""}<br>Going back to the chat...</div>`; }
  else h += `<div class="warn"><b>NOT sent.</b>${j.label ? "<br>" + esc(j.label) : ""}<br>${esc(j.msg)}</div><div class="box"><a href="${back}">Back to chat</a></div>`;
  res.send(page("Sending", h + `</div>`, head));
});
app.get("/auto", (req, res) => {
  res.setHeader("Set-Cookie", `wa_auto=${req.query.v === "1" ? 1 : 0}; Path=/; Max-Age=2592000; SameSite=Lax`);
  res.redirect(safeBack(req.query.r));
});
app.get("/menu", (req, res) => {
  const auto = cookieOf(req, "wa_auto") === "1", li = String(sock?.user?.id || "").split(/[:@]/)[0];
  const h = hdr("Menu", "menu", { auto }, req) + `<div class="w"><div class="box"><b>Status:</b> ${isConnected ? "WhatsApp connected" + (li ? " (+" + esc(li) + ")" : "") : esc(statusNote)}<br>` +
    `<b>Auto-refresh:</b> ${auto ? "ON (home every 20s, chat every 30s)" : "OFF"}<br><b>SMS alert to keypad:</b> ${NOTIFY ? "ON" : "off (set NOTIFY_SMS=1)"}<br><b>AI:</b> ${AI_PROVIDER && AI_KEY ? "ready (" + esc(AI_PROVIDER) + ")" : "not set up"}<br>` +
    `<b>Browser:</b> ${esc(String(req.headers["user-agent"] || "?").slice(0, 120))}<br><b>ffmpeg (voice notes):</b> ${FFMPEG ? "ready" : "MISSING - voice notes may not play. In Termux run: pkg install ffmpeg"}<br><b>Last send error:</b> ${lastErr ? esc(lastErr) : "none"}</div>` +
    `<div class="box"><b>Keys:</b> type a number in the Key box and press Go (Go is the button that submits it; many keypad browsers cannot submit with the OK key). Home: 11, 12, 13... open that chat. Chat: 1 back, 2 attach, 3 type, 4 quick reply, 5 reload, 6 show photos/audio/docs, 7 more, 8 older, 9 newer.</div>` +
    `<div class="box"><b>Tamil/Malayalam pictures:</b> ${resvgState === "ok" ? "ready" : resvgState === "loading" ? "starting" : "NOT installed (run the update command again)"}</div>` +
    `<div class="box"><small>Auto-refresh reloads the page so new messages appear (keypad browsers cannot receive push alerts). Turn it OFF while typing long messages, or type on the Type page (9), which never refreshes.</small></div></div>`;
  res.send(page("Menu", h));
});

// emoji pictures: downloaded once from the Twemoji project, then kept on this phone
const EMO_DIR = path.join(DATA, "emoji"); try { fs.mkdirSync(EMO_DIR, { recursive: true }); } catch {}
const emoMiss = new Map();
app.get("/emo/:f", async (req, res) => {
  const f = String(req.params.f);
  if (!/^[0-9a-f]{2,8}(-[0-9a-f]{2,8}){0,10}\.png$/.test(f)) return res.status(404).end();
  const p = path.join(EMO_DIR, f);
  if (BROWSER_CACHE) res.setHeader("Cache-Control", "private, max-age=31536000");
  if (fs.existsSync(p)) return res.type("png").sendFile(p);
  if (Date.now() - (emoMiss.get(f) || 0) < 600000) return res.status(404).end();
  if (ResvgClass) for (const u of [`https://raw.githubusercontent.com/jdecked/twemoji/v15.1.0/assets/svg/${f.replace(".png", ".svg")}`, `https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/svg/${f.replace(".png", ".svg")}`]) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
      if (r.ok) { const png = new ResvgClass(await r.text(), { fitTo: { mode: "width", value: 20 } }).render().asPng(); fs.writeFileSync(p, png); return res.type("png").send(png); }
    } catch {}
  }
  for (const u of [`https://raw.githubusercontent.com/jdecked/twemoji/v15.1.0/assets/72x72/${f}`, `https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/72x72/${f}`]) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
      if (r.ok) { fs.writeFileSync(p, Buffer.from(await r.arrayBuffer())); return res.type("png").sendFile(p); }
    } catch {}
  }
  emoMiss.set(f, Date.now()); res.status(404).end();
});

// voice note made from typed text (optional: pkg install espeak ffmpeg)
const VOICES = [["en", "English"], ["ta", "Tamil"], ["ml", "Malayalam"], ["hi", "Hindi"], ["ar", "Arabic"]];
app.get("/voice", (req, res) => {
  const jid = String(req.query.jid || ""); if (!chats[jid]) return res.redirect("/");
  res.send(page("Voice", hdr("Voice note to " + getName(jid), "back", { back: `/chat?jid=${q(jid)}` }, req) + `<div class="w"><form method="POST" action="/voice" class="box"><input type="hidden" name="jid" value="${esc(jid)}">Type your message. It is spoken by a computer voice and sent as a WhatsApp voice note.<br><select name="lang">${VOICES.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select><br><textarea class="big" name="text" rows="4"></textarea><br><button type="submit">Send voice note</button></form><small>Needs the Termux packages espeak and ffmpeg. A real microphone recording is not possible from a keypad browser.</small></div>`));
});
app.post("/voice", wrap(async (req, res) => {
  const jid = String(req.body.jid || ""), text = String(req.body.text || "").trim().slice(0, 600), lang = VOICES.some(([v]) => v === req.body.lang) ? req.body.lang : "en";
  if (!JID_OK.test(jid) || !text) return res.redirect("/");
  if (!sock || !isConnected) return offline(res, `/chat?jid=${q(jid)}`);
  const id = startJob(async () => {
    const wav = path.join(TMP_DIR, "tts" + Date.now() + ".wav");
    let ok = false;
    for (const bin of ["espeak-ng", "espeak"]) if (!ok) ok = await run(bin, ["-v", lang, "-s", "150", "-w", wav, text]);
    if (!ok) return { error: "Voice needs the espeak package. In Termux run: pkg install espeak ffmpeg" };
    const buf = fs.readFileSync(wav); try { fs.unlinkSync(wav); } catch {}
    return doSend(jid, "voice", { buffer: buf, originalname: "voice.wav", mimetype: "audio/wav" }, "");
  });
  res.redirect(`/job?id=${id}&jid=${q(jid)}`);
}));



// ---------- storage: what this app keeps on the Android phone, and how to clear it ----------
const dirInfo = (d) => { let n = 0, b = 0; try { for (const f of fs.readdirSync(d)) { try { const st = fs.statSync(path.join(d, f)); if (st.isFile()) { n++; b += st.size; } } catch {} } } catch {} return { n, b }; };
const mb = (b) => (b / 1048576).toFixed(1) + " MB";
function trimDir(d, maxBytes) {
  try {
    const fl = fs.readdirSync(d).map((f) => { const st = fs.statSync(path.join(d, f)); return { f, t: st.mtimeMs, b: st.size }; }).sort((a, b) => a.t - b.t);
    let tot = fl.reduce((a, x) => a + x.b, 0);
    for (const x of fl) { if (tot <= maxBytes) break; try { fs.unlinkSync(path.join(d, x.f)); tot -= x.b; } catch {} }
  } catch {}
}
setInterval(() => { trimDir(EMO_DIR, 3 * 1048576); trimDir(TXT_DIR, 10 * 1048576); trimDir(MEDIA_DIR, 300 * 1048576); }, 600000);
app.get("/space", (req, res) => {
  const m = dirInfo(MEDIA_DIR), e = dirInfo(EMO_DIR), t = dirInfo(TXT_DIR), f = dirInfo(FONT_DIR);
  let cj = 0; try { cj = fs.statSync(F_CHATS).size; } catch {}
  res.send(page("Storage", hdr("Storage", "space", {}, req) + `<div class="w"><div class="box"><b>Kept on the ANDROID phone (not on the Nokia):</b><br>Received photos, audio, videos, files: ${m.n} files, ${mb(m.b)} (deleted automatically after ${MEDIA_HOURS} hours)<br>Emoji pictures: ${mb(e.b)} | Text pictures: ${mb(t.b)} (trimmed automatically)<br>Fonts for Tamil/Malayalam: ${mb(f.b)}<br>Chat history: ${mb(cj)} (last ${MAX_MSGS} messages per chat)</div>` +
    `<form method="POST" action="/space" class="box"><input type="hidden" name="what" value="media"><button type="submit">Delete received files now</button></form><form method="POST" action="/space" class="box"><input type="hidden" name="what" value="pics"><button type="submit">Delete emoji and text pictures</button></form>` +
    `<div class="box"><small>The Nokia browser itself keeps nothing from this app unless BROWSER_CACHE=1. If it still says memory is full, clear the browser's cache or history in its own settings.</small></div></div>`));
});
app.post("/space", (req, res) => {
  const wipe = (d) => { try { for (const f of fs.readdirSync(d)) try { fs.unlinkSync(path.join(d, f)); } catch {} } catch {} };
  if (req.body.what === "media") { wipe(MEDIA_DIR); for (const c of Object.values(chats)) for (const m of c.messages) { m.mediaFile = null; } saveSoon(); }
  if (req.body.what === "pics") { wipe(EMO_DIR); wipe(TXT_DIR); }
  res.redirect("/space");
});

// ---------- AI assistant (your own free API key; Meta AI itself cannot be used from this bridge) ----------
let AI_PROVIDER = (process.env.AI_PROVIDER || "").toLowerCase(), AI_KEY = process.env.AI_KEY || "";
const aiModelFor = (p) => (p === "claude" ? "claude-haiku-5-5" : p === "gemini" ? "gemini-flash-latest" : p === "openai" ? "llama-3.3-70b-versatile" : "");
const aiUrlFor = (p) => (p === "openai" ? "https://api.groq.com/openai/v1/chat/completions" : "");
let AI_MODEL = process.env.AI_MODEL || aiModelFor(AI_PROVIDER);
let AI_URL = process.env.AI_URL || aiUrlFor(AI_PROVIDER);
const AI_SYS = "You are a helpful general assistant used from a small keypad phone. Answer in plain text only: no markdown, no tables. Keep it under 120 words unless asked for more. Reply in the language of the question.";
let aiHist = [], aiTimes = [];
async function aiCall(url, headers, body) {
  let r;
  try { r = await fetch(url, { method: "POST", signal: AbortSignal.timeout(40000), headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }); }
  catch (e) { throw new Error(e.name === "TimeoutError" ? "The AI service took too long. Try again." : "Cannot reach the AI service from the Android phone (" + (e.cause?.code || e.message) + "). Check that phone's internet."); }
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch {}
  if (!r.ok) throw Object.assign(new Error(`${AI_PROVIDER} refused (HTTP ${r.status}): ${j.error?.message || j.message || t.slice(0, 200)}`), { status: r.status });
  return j;
}
async function askAI(text) {
  aiTimes = aiTimes.filter((t) => Date.now() - t < 3600000);
  if (aiTimes.length >= 30) throw new Error("Limit reached: 30 questions per hour. Try later.");
  aiTimes.push(Date.now());
  const msgs = [...aiHist.slice(-6), { role: "user", content: text }];
  let out = "";
  if (AI_PROVIDER === "gemini") {
    let err;
    for (const m of [...new Set([AI_MODEL, "gemini-2.5-flash", "gemini-2.0-flash", "gemini-1.5-flash"])]) {
      try {
        const j = await aiCall(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, { "x-goog-api-key": AI_KEY }, { systemInstruction: { parts: [{ text: AI_SYS }] }, contents: msgs.map((x) => ({ role: x.role === "assistant" ? "model" : "user", parts: [{ text: x.content }] })) });
        out = (j.candidates?.[0]?.content?.parts || []).map((x) => x.text || "").join(""); AI_MODEL = m; err = null; break;
      } catch (e) { err = e; if (e.status !== 404) break; }
    }
    if (err) throw err;
  } else if (AI_PROVIDER === "claude") {
    const j = await aiCall("https://api.anthropic.com/v1/messages", { "x-api-key": AI_KEY, "anthropic-version": "2023-06-01" }, { model: AI_MODEL, max_tokens: 600, system: AI_SYS, messages: msgs });
    out = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  } else {
    const j = await aiCall(AI_URL, { Authorization: "Bearer " + AI_KEY }, { model: AI_MODEL, max_tokens: 600, messages: [{ role: "system", content: AI_SYS }, ...msgs] });
    out = j.choices?.[0]?.message?.content || "";
  }
  out = out.trim() || "(empty answer)";
  aiHist.push({ role: "user", content: text }, { role: "assistant", content: out }); aiHist = aiHist.slice(-12);
  return out;
}
const setEnvLine = (k, v) => {
  try {
    const f = path.join(__dirname, ".env"); let t = ""; try { t = fs.readFileSync(f, "utf8"); } catch {}
    t = t.split(/\r?\n/).filter((l) => l && !l.startsWith(k + "=")).concat(`${k}='${v}'`).join("\n") + "\n";
    fs.writeFileSync(f, t, { mode: 0o600 }); return true;
  } catch { return false; }
};
app.post("/aisetup", wrap(async (req, res) => {
  const p = ["gemini", "openai", "claude"].includes(req.body.provider) ? req.body.provider : "", k = String(req.body.key || "").replace(/\s/g, "");
  if (!p || !/^[A-Za-z0-9_\-.]{10,300}$/.test(k)) return res.send(page("AI", hdr("AI assistant", "ai", {}, req) + `<div class="warn">That key does not look right (letters, digits, - and _ only, no spaces). <a href="/ai">Try again</a></div>`));
  AI_PROVIDER = p; AI_KEY = k; AI_MODEL = aiModelFor(p); AI_URL = aiUrlFor(p); aiHist = [];
  const saved = setEnvLine("AI_PROVIDER", p) && setEnvLine("AI_KEY", k);
  res.send(page("AI", hdr("AI assistant", "ai", {}, req) + `<div class="box"><b>Saved.</b> ${saved ? "It also stays after a restart." : "Only for this run (could not write .env)."} <a href="/ai">Ask a question</a></div>`));
}));
let aiErr = "";
const AI_CHIPS = ["Summarise today's top news", "Explain this in simple words:", "Translate to Tamil:", "Give me a short recipe idea"];
const aiHdr = (req) => `<div class="aih"><b class="t">AI Chat</b><br>${keysHtml([[1, "Back", "/more"], [2, "New chat", "/ai?new=1"], [3, "Test", "/aitest"], [4, "Key", "/ai?reset=1"]])}</div>`;
const aiForm = (chips) => `<a name="ask"></a><form method="POST" action="/ai"><textarea class="big" name="text" rows="2" placeholder="Ask anything"></textarea><br><button class="ais" type="submit">Send</button></form>` + (chips ? `<div>${AI_CHIPS.map((c) => `<form method="POST" action="/ai" class="q"><input type="hidden" name="text" value="${esc(c)}"><button class="aib" type="submit">${esc(c.length > 26 ? c.slice(0, 26) + "..." : c)}</button></form>`).join(" ")}</div>` : "");
app.get("/ai", (req, res) => {
  if (req.query.new) { aiHist = []; aiErr = ""; }
  let h = aiHdr(req) + `<div class="aiw">`;
  if (!AI_PROVIDER || !AI_KEY || req.query.reset === "1") {
    h += `<div class="aig">${req.query.reset === "1" ? "Change the AI key" : "Set up AI"}</div><div class="aia">Paste a free key. Get one at aistudio.google.com (Gemini) or console.groq.com (Groq). It is saved on the Android phone only.</div><form method="POST" action="/aisetup">Service: <select name="provider"><option value="gemini">Google Gemini (free)</option><option value="openai">Groq (free)</option><option value="claude">Claude (paid)</option></select><br>Key: <input name="key" size="20" autocomplete="off"><br><button class="ais" type="submit">Save</button></form></div>`;
    return res.send(page("AI Chat", h));
  }
  if (!aiHist.length) h += `<div class="aig">Hello! How can I help today?</div>`;
  for (const m of aiHist.slice(-8)) h += m.role === "user" ? `<div class="aiu">${rich(m.content, 14) ?? esc(m.content)}</div>` : `<div class="aia">${rich(m.content, 14) ?? emoHtml(nl(m.content))}</div>`;
  if (aiErr) h += `<div class="aie"><b>Could not get an answer.</b><br>${esc(aiErr)}<br><a href="/aitest">Run the AI test</a></div>`;
  h += aiForm(!aiHist.length) + `<small>${esc(AI_PROVIDER)} / ${esc(AI_MODEL)}</small></div>`;
  res.send(page("AI Chat", h));
});
app.post("/ai", wrap(async (req, res) => {
  const text = String(req.body.text || "").trim().slice(0, 1000);
  if (!text || !AI_PROVIDER || !AI_KEY) return res.redirect(303, "/ai");
  aiErr = "";
  try { await askAI(text); } catch (e) { aiErr = e.name === "TimeoutError" ? "The AI took too long. Try again." : e.message; }
  res.redirect(303, "/ai#ask");
}));
app.get("/aitest", wrap(async (req, res) => {
  let h = aiHdr(req) + `<div class="aiw"><div class="aia"><b>Provider:</b> ${esc(AI_PROVIDER || "not set")}<br><b>Model:</b> ${esc(AI_MODEL || "-")}<br><b>Key:</b> ${AI_KEY ? esc(AI_KEY.slice(0, 4)) + "... (" + AI_KEY.length + " characters)" : "not set"}</div>`;
  if (AI_PROVIDER && AI_KEY) {
    const keep = aiHist, kt = aiTimes; aiHist = [];
    try { const t0 = Date.now(); const a = await askAI("Reply with the single word OK."); h += `<div class="aia"><b>Working.</b> Answer: ${esc(a.slice(0, 60))} (${Date.now() - t0} ms)</div>`; }
    catch (e) { h += `<div class="aie"><b>FAILED:</b> ${esc(e.message)}<br><small>Key from the wrong service, a typo, no internet on the Android phone, or the free limit reached.</small></div>`; }
    aiHist = keep; aiTimes = kt;
  }
  res.send(page("AI test", h + `</div>`));
}));

// ---------- news headlines (Google News RSS, fetched by the phone, cached 10 minutes) ----------
const NEWS = { tn: { name: "Tamil Nadu", q: "Tamil Nadu", gl: "IN" }, kl: { name: "Kerala", q: "Kerala", gl: "IN" }, uae: { name: "UAE", q: 'UAE OR Dubai OR "Abu Dhabi"', gl: "AE" }, in: { name: "India", q: "India", gl: "IN" }, world: { name: "World", q: "world news", gl: "US" } };
const unx = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&").replace(/<[^>]+>/g, "").trim();
function parseRss(x) {
  return (x.match(/<item>[\s\S]*?<\/item>/g) || []).slice(0, 12).map((it) => {
    const g = (t) => { const m = it.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)); return m ? unx(m[1]) : ""; };
    let title = g("title"); const src = g("source");
    if (src && title.endsWith(" - " + src)) title = title.slice(0, -(src.length + 3));
    return { title, src, link: g("link"), ts: Date.parse(g("pubDate")) || 0 };
  }).filter((i) => i.title);
}
const newsCache = new Map();
async function getNews(t, l) {
  const T = NEWS[t], lang = T.gl === "IN" && (l === "ta" || l === "ml") ? l : "en";
  const hl = lang !== "en" ? lang : T.gl === "IN" ? "en-IN" : T.gl === "US" ? "en-US" : "en", key = t + lang, hit = newsCache.get(key);
  if (hit && Date.now() - hit.t < 600000) return hit.items;
  const r = await fetch(`https://news.google.com/rss/search?q=${q(T.q + " when:1d")}&hl=${hl}&gl=${T.gl}&ceid=${T.gl}:${lang}`, { signal: AbortSignal.timeout(15000), headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) throw new Error("News server answered " + r.status);
  const items = parseRss(await r.text()); newsCache.set(key, { t: Date.now(), items });
  return items;
}
const ago = (t) => { if (!t) return ""; const m = Math.max(1, Math.round((Date.now() - t) / 60000)); return m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " d ago"; };
app.get("/news", wrap(async (req, res) => {
  const t = NEWS[req.query.t] ? String(req.query.t) : "tn", l = ["ta", "ml"].includes(req.query.l) ? String(req.query.l) : "";
  let h = hdr("News: " + NEWS[t].name, "news", { t, l }, req) + `<div class="w">`;
  if (NEWS[t].gl === "IN") h += `<small>Language: <a href="/news?t=${t}">English</a> | <a href="/news?t=${t}&amp;l=ta">Tamil</a> | <a href="/news?t=${t}&amp;l=ml">Malayalam</a> (needs a font on your phone)</small>`;
  try {
    const items = await getNews(t, l);
    if (!items.length) h += `<div class="warn">No headlines found right now.</div>`;
    items.forEach((it, i) => { h += `<div class="box"><b>${i + 1}.</b> ${rich(it.title) ?? "<b>" + esc(it.title) + "</b>"}<br><small>${esc(plainEmo(it.src))}${it.src && it.ts ? " - " : ""}${esc(ago(it.ts))}</small> <a href="${esc(it.link)}">[Open]</a></div>`; });
  } catch (e) { h += `<div class="warn">Could not load news: ${esc(e.message)}</div>`; }
  res.send(page("News", h + `</div>`));
}));
app.use((err, req, res, next) => {
  const big = err && err.code === "LIMIT_FILE_SIZE";
  res.status(big ? 413 : 400).send(page("Error", `<p class="warn">${big ? "File too big (max 16 MB)." : "Bad request."}</p><a href="/">Home</a>`));
});

app.listen(PORT, HOST, () => console.log(`WhatsApp Keypad ready on http://${HOST}:${PORT}${DEMO ? " (DEMO MODE)" : ""}`));
if (isRegistered() || process.env.AUTO_PAIR === "1") startWA();
else if (!DEMO) { statusNote = "Not linked yet. When your main WhatsApp shows the 'Link with phone number' screen, press ENTER in Termux (pair.sh) or tap 'Get a new pairing code' here."; console.log(statusNote); }
