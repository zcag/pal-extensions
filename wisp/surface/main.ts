// The conversation page. It keeps nothing of Wisp's: the extension answers
// `open` with the page model (thread.ts) and every change after it (`send`,
// `act`, `older`, `react`, `transcribe`) with the next one, and posts one
// whenever the stream says the conversation moved. The body takes the
// network's look (`skin-*` in style.css): bubbles for the chat apps, rows
// for Slack and the rest, a card per message for mail.
//
// Keys: typing goes to the field, Enter sends, Shift+Enter breaks the line.
// With the field empty (or no field), ↑ ↓ walk the messages, R replies to
// the one under the cursor, E reacts, O opens its first link, Enter opens
// it in Wisp. Links, files, photos and link cards open on a click. The
// panel's actions (⌘K) arrive through `onAction`.
import type { SurfaceKit } from "@zcag/pal";
import type { Block, Part } from "../rich.ts";
import type { Page, PageMessage } from "../thread.ts";

declare const pal: SurfaceKit;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const scroller = $("scroll"), list = $("list"), field = $<HTMLTextAreaElement>("field");
const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const BUBBLES = new Set(["whatsapp", "telegram", "sms", "instagram", "x"]);
const TIME_INSIDE = new Set(["whatsapp", "telegram"]);

/** A finger, not a keyboard: the field is focused only when tapped (focus raises the phone's keyboard), Enter breaks the line, and a tap on a message offers the reactions and Reply. */
const touch = matchMedia("(pointer: coarse)").matches;
const toField = () => { if (!touch) field.focus(); };

let page: Page | undefined;
let cursor: number | undefined;
let replyTo: PageMessage | undefined;
let reacting: number | undefined;
let opened = new Set<number>();
let loadingOlder = false;
/** The reader is at the newest message: what loads or arrives keeps them there. */
let stick = true;
let pinnedAt = 0;
function pin() { stick = true; pinnedAt = performance.now(); scroller.scrollTop = scroller.scrollHeight; }
let busy = false;

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const fullTime = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const mailTime = (iso: string) => {
  const d = new Date(iso), now = new Date();
  return d.toDateString() === now.toDateString() ? time(iso) : d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() !== now.getFullYear() && { year: "numeric" }) }) + `, ${time(iso)}`;
};

// ---- drawing ----------------------------------------------------------------------------

const TICK = '<path d="M2.5 8.6 5.6 11.6 12.6 4.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>';
const TICK2 = '<path d="M1.2 8.6 4.3 11.6 11.3 4.4M7.6 11.2l.4.4 7-7.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>';
function ticks(m: PageMessage): string {
  if (!m.status) return "";
  if (m.status === "pending") return '<svg class="tick pending" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 5v3.3l2 1.3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  if (m.status === "failed") return '<span class="tick failed" title="Not sent">!</span>';
  return `<svg class="tick ${m.status}" viewBox="0 0 16 16">${m.status === "sent" ? TICK : TICK2}</svg>`;
}

function face(src: string | undefined, initial: string, color: string, cls = "face"): string {
  return src ? `<img class="${cls}" src="${src}" alt="">` : `<span class="${cls} ini" style="background:${color}">${esc(initial)}</span>`;
}

function parts(ps: Part[]): string {
  return ps.map((p) => {
    if (p.t === "\n") return "<br>";
    let h = esc(p.t);
    if (p.code) h = `<code>${h}</code>`;
    if (p.b) h = `<b>${h}</b>`;
    if (p.i) h = `<i>${h}</i>`;
    if (p.s) h = `<s>${h}</s>`;
    if (p.mention) h = `<span class="mention${p.mention === "me" ? " me" : ""}">${h}</span>`;
    if (p.href) h = `<a href="${esc(p.href)}" data-href="${esc(p.href)}" title="${esc(p.href)}">${h}</a>`;
    return h;
  }).join("");
}

function body(bs: Block[]): string {
  let out = "", ul = "";
  const flush = () => { if (ul) { out += `<ul>${ul}</ul>`; ul = ""; } };
  for (const b of bs) {
    if (b.kind === "li") { ul += `<li>${parts(b.parts)}</li>`; continue; }
    flush();
    if (b.kind === "pre") out += `<pre>${esc(b.text)}</pre>`;
    else if (b.kind === "quote") out += `<blockquote>${parts(b.parts)}</blockquote>`;
    else if (b.kind === "h") out += `<h4>${parts(b.parts)}</h4>`;
    else out += `<p>${parts(b.parts)}</p>`;
  }
  flush();
  return out;
}

const FILE_ICON: Record<string, string> = {
  voice: '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  video: '<rect x="3" y="6" width="13" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m16 10.5 5-3v9l-5-3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="9" cy="10" r="1.8" fill="currentColor"/><path d="m4 18 5.5-5 4 3.5 2.5-2 4 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  file: '<path d="M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M14 3v5h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
};
FILE_ICON.audio = FILE_ICON.voice;
FILE_ICON.sticker = FILE_ICON.image;

function photos(m: PageMessage): string {
  const pics = m.files.filter((f) => f.image);
  return pics.length ? `<div class="photos n${Math.min(pics.length, 4)}">${pics.map((f) => `<img class="photo${f.kind === "sticker" ? " sticker" : ""}" src="${f.image}" alt="${esc(f.name)}" data-file="${f.id}">`).join("")}</div>` : "";
}

function files(m: PageMessage): string {
  let out = "";
  for (const f of m.files.filter((x) => !x.image)) {
    const ext = /\.([a-z0-9]{1,5})$/i.exec(f.name)?.[1]?.toUpperCase();
    out += `<button class="file" type="button" tabindex="-1" data-${f.ask ? "transcribe" : "file"}="${f.ask ? m.id : f.id}">
      <span class="ficon k-${esc(f.kind)}"><svg viewBox="0 0 24 24">${FILE_ICON[f.kind] ?? FILE_ICON.file}</svg></span>
      <span class="fname">${esc(f.name)}</span>
      <span class="fmeta">${f.ask ? `${touch ? "Tap" : "Click"} for its words` : [ext, f.size].filter((x): x is string => !!x).map(esc).join(" · ")}</span></button>`;
  }
  return out;
}

function cards(m: PageMessage): string {
  return m.cards.map((c) => `<div class="card"${c.link ? ` data-href="${esc(c.link)}"` : ""}>
    ${c.site ? `<div class="csite">${esc(c.site)}</div>` : ""}
    ${c.title ? `<div class="ctitle">${esc(c.title)}</div>` : ""}
    ${c.text ? `<div class="ctext">${esc(c.text)}</div>` : ""}
    ${c.image ? `<img class="cimg" src="${c.image}" alt="">` : ""}
  </div>`).join("");
}

function reactions(m: PageMessage): string {
  if (!m.reactions.length) return "";
  const skin = page!.skin;
  if (BUBBLES.has(skin)) {
    const total = m.reactions.reduce((n, r) => n + r.n, 0);
    return `<div class="reacts" title="${esc(m.reactions.map((r) => `${r.emoji} ${r.who}`).join("\n"))}">${m.reactions.slice(0, 4).map((r) => `<span>${esc(r.emoji)}</span>`).join("")}${total > 1 ? `<em>${total}</em>` : ""}</div>`;
  }
  return `<div class="reacts">${m.reactions.map((r) => `<span class="pill${r.mine ? " mine" : ""}" title="${esc(r.who)}"><i>${esc(r.emoji)}</i>${r.n}</span>`).join("")}</div>`;
}

function quote(m: PageMessage): string {
  if (!m.quote) return "";
  return `<div class="quote"${m.quote.id ? ` data-goto="${m.quote.id}"` : ""}>${m.quote.who ? `<b>${esc(m.quote.who)}</b>` : ""}<span>${esc(m.quote.text)}</span></div>`;
}

function extras(m: PageMessage): string {
  return [
    m.transcript ? `<div class="transcript">“${esc(m.transcript)}”</div>` : "",
    photos(m), files(m), cards(m),
  ].join("");
}

function textOf(m: PageMessage): string {
  if (m.deleted) return `<p class="gone">${m.fromMe ? "You deleted this message" : "This message was deleted"}</p>`;
  return body(m.blocks);
}

/** Room at the end of the last line for the time, so a short message keeps it on the same line, as WhatsApp does. */
function withSpacer(html: string, m: PageMessage): string {
  if (!html.endsWith("</p>")) return html;
  const w = (m.edited ? 44 : 0) + (m.fromMe ? 70 : 50);
  return `${html.slice(0, -4)}<span class="spacer" style="width:${w}px"></span></p>`;
}

function bubble(m: PageMessage): string {
  const p = page!, inside = TIME_INSIDE.has(p.skin);
  const name = p.group && !m.fromMe && m.first ? `<div class="name" style="color:${m.color}">${esc(m.who)}</div>` : "";
  const meta = `<span class="meta" title="${esc(fullTime(m.at))}">${m.edited ? "edited " : ""}${time(m.at)}${ticks(m)}</span>`;
  const hasMedia = m.files.some((f) => f.image) && !m.blocks.length;
  const text = inside && !m.big ? withSpacer(textOf(m), m) : textOf(m);
  const content = m.big
    ? `<div class="big">${textOf(m)}${inside ? meta : ""}</div>`
    : `<div class="bubble${hasMedia ? " media" : ""}">${name}${m.forwarded ? '<div class="fwd">Forwarded</div>' : ""}${quote(m)}${photos(m)}${m.blocks.length || m.deleted ? `<div class="text">${text}${inside ? meta : ""}</div>` : ""}${m.transcript ? `<div class="transcript">“${esc(m.transcript)}”</div>` : ""}${files(m)}${cards(m)}${inside && !m.blocks.length && !m.deleted ? `<div class="metarow">${meta}</div>` : ""}</div>`;
  const showFace = p.group && !m.fromMe;
  const faceAt = p.skin === "whatsapp" ? m.first : m.last;
  return `<div class="msg ${m.fromMe ? "out" : "in"}${m.first ? " first" : ""}${m.last ? " last" : ""}${m.big ? " bigm" : ""}" data-id="${m.id}">
    ${showFace ? `<div class="av">${faceAt ? face(m.avatar, m.initial, m.color) : ""}</div>` : ""}
    <div class="col">${content}${reactions(m)}${!inside && m.last ? `<div class="under">${m.edited ? "Edited · " : ""}${time(m.at)}${m.fromMe && m.status ? ` · ${m.status === "read" ? "Seen" : m.status === "delivered" ? "Delivered" : m.status === "pending" ? "Sending" : m.status === "failed" ? "Not sent" : "Sent"}` : ""}</div>` : ""}</div>
  </div>`;
}

function rowMsg(m: PageMessage): string {
  const head = m.first
    ? `<div class="head"><b class="who">${esc(m.who)}</b><time title="${esc(fullTime(m.at))}">${time(m.at)}</time>${m.edited ? '<span class="ed">(edited)</span>' : ""}</div>`
    : "";
  return `<div class="msg row${m.first ? " first" : ""}" data-id="${m.id}">
    <div class="gutter">${m.first ? face(m.avatar, m.initial, m.color) : `<time class="hover">${time(m.at)}</time>`}</div>
    <div class="col">${head}${m.forwarded ? '<div class="fwd">Forwarded</div>' : ""}${quote(m)}<div class="text">${textOf(m)}</div>${extras(m)}${reactions(m)}${m.thread ? `<div class="thread" data-web="${m.id}">${m.thread} ${m.thread === 1 ? "reply" : "replies"}<span>View thread</span></div>` : ""}</div>
  </div>`;
}

function mailMsg(m: PageMessage, open: boolean): string {
  const e = m.email;
  const from = e?.from ?? m.who;
  return `<article class="msg mail${open ? " open" : ""}" data-id="${m.id}">
    <div class="mhead" data-toggle="${m.id}">
      ${face(m.avatar, m.initial, m.color)}
      <div class="mwho"><div><b>${esc(m.fromMe ? "me" : from)}</b>${e?.address ? ` <span class="addr">&lt;${esc(e.address)}&gt;</span>` : ""}</div>
        <div class="mto">${open ? (e?.to ? `to ${esc(e.to)}` : "") : esc(m.blocks.map((b) => (b.kind === "pre" ? b.text : b.parts.map((p) => p.t).join(""))).join(" ").slice(0, 160))}</div></div>
      <time title="${esc(fullTime(m.at))}">${mailTime(m.at)}</time>
    </div>
    ${open ? `<div class="mbody"><div class="text">${textOf(m)}</div>${m.cut ? '<button class="more" type="button" tabindex="-1" data-web="' + m.id + '" title="The quoted text is in Wisp">•••</button>' : ""}${extras(m)}${reactions(m)}</div>` : ""}
  </article>`;
}

function dayNode(label: string): string {
  return `<div class="day"><span>${esc(label)}</span></div>`;
}

function header(p: Page): string {
  const badges = [
    ...(p.unread ? [`<span class="badge unread">${p.unread} unread</span>`] : []),
    ...p.badges.map((b) => `<span class="badge ${b.tone}">${esc(b.text)}</span>`),
  ].join("");
  return `${face(p.avatar, p.initial, p.color, `hface${p.skin === "slack" && p.title.startsWith("#") ? " hash" : ""}`)}
    <div class="htext"><div class="hsub">${esc(p.subtitle)}</div>${p.skin === "mail" && p.messages[0]?.subject ? `<div class="hsubj">${esc(p.messages[0].subject)}</div>` : ""}</div>
    <div class="hbadges">${badges}</div>
    <div class="hacts">
      <button type="button" tabindex="-1" data-act="todo" title="To do (⌘T)"><svg viewBox="0 0 24 24"><path d="M5 12.5 9.5 17 19 7.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <button type="button" tabindex="-1" data-act="archive" title="Done (⌘E)"><svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="4.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5.5 9v9.5a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>
      <button type="button" tabindex="-1" data-act="web" title="Open in Wisp (⌘O)"><svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
    </div>`;
}

function draw(keep: "bottom" | "older" | "auto" = "auto") {
  const p = page;
  if (!p) return;
  document.body.className = `skin-${p.skin}${p.group ? " group" : ""}`;
  document.documentElement.style.setProperty("--brand", p.brand);
  $("head").innerHTML = header(p);
  const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 60;
  const fromBottom = scroller.scrollHeight - scroller.scrollTop;
  const lastTheirs = [...p.messages].reverse().find((m) => !m.fromMe)?.id;
  const lastId = p.messages.at(-1)?.id;
  let html = "", inDay = false;
  for (const m of p.messages) {
    if (m.day && p.skin !== "mail") { html += `${inDay ? "</section>" : ""}<section class="dayblock">${dayNode(m.day)}`; inDay = true; }
    html += p.skin === "mail" ? mailMsg(m, opened.has(m.id) || m.id === lastId || (m.id === lastTheirs && p.unread > 0)) : BUBBLES.has(p.skin) ? bubble(m) : rowMsg(m);
  }
  if (inDay) html += "</section>";
  if (p.problem) html += `<div class="problem">${esc(p.problem)}</div>`;
  else if (!p.messages.length) html += `<div class="empty">No messages yet</div>`;
  list.innerHTML = html;
  const older = $("older");
  older.hidden = !p.more;
  older.textContent = loadingOlder ? "Loading…" : "Older messages";
  if (cursor && !p.messages.some((m) => m.id === cursor)) cursor = undefined;
  mark();
  if (keep === "bottom" || (keep === "auto" && (atBottom || stick))) pin();
  else scroller.scrollTop = scroller.scrollHeight - fromBottom;
  composer();
  jump();
}

const nearBottom = (px = 60) => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < px;
const jump = () => { $("jump").hidden = nearBottom(160); };

function mark() {
  for (const el of list.querySelectorAll(".msg.sel")) el.classList.remove("sel");
  if (!cursor) return;
  const el = list.querySelector(`.msg[data-id="${cursor}"]`);
  el?.classList.add("sel");
  el?.scrollIntoView({ block: "nearest" });
}

function composer() {
  const p = page!;
  $("fieldrow").hidden = !p.canSend;
  const ro = $("readonly");
  ro.hidden = p.canSend;
  ro.textContent = p.canSend ? "" : "Sending is off for this account in Wisp";
  field.placeholder = replyTo ? `Reply to ${replyTo.who}` : p.placeholder;
  const rp = $("replying");
  rp.hidden = !replyTo;
  rp.innerHTML = replyTo ? `<div class="quote"><b>${esc(replyTo.who)}</b><span>${esc(replyTo.blocks.map((b) => (b.kind === "pre" ? b.text : b.parts.map((x) => x.t).join(""))).join(" ").slice(0, 140) || replyTo.files[0]?.name || "")}</span></div><button type="button" tabindex="-1" data-cancel-reply aria-label="Stop replying">×</button>` : "";
  const dr = $("drafted");
  dr.hidden = !(p.draft?.by && field.value === p.draft.text);
  dr.textContent = p.draft?.by ? `Drafted by ${p.draft.by}: read it before you send` : "";
  $("send").classList.toggle("on", !!field.value.trim());
  const pk = $("picker");
  pk.hidden = !reacting;
  pk.innerHTML = reacting ? (touch && p.canSend ? '<button type="button" tabindex="-1" class="reply" data-act="reply-to">Reply</button>' : "") + REACTIONS.map((e, i) => `<button type="button" tabindex="-1" data-react="${e}" title="${i + 1}">${e}</button>`).join("") + (touch ? "" : '<span class="hint">1–6, Esc to close</span>') : "";
  grow();
}

function grow() {
  field.style.height = "auto";
  field.style.height = Math.min(field.scrollHeight, 140) + "px";
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string, bad = false) {
  const t = $("toast");
  t.textContent = text;
  t.className = bad ? "bad" : "";
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 4000 : 1800);
}

// ---- talking to the extension -----------------------------------------------------------

type Reply = { page?: Page; note?: string; error?: string };
async function ask(msg: Record<string, unknown>, keep: "bottom" | "older" | "auto" = "auto"): Promise<Reply | undefined> {
  try {
    const r = (await pal.send(msg)) as Reply | Page | undefined;
    const reply: Reply | undefined = r && "skin" in r ? { page: r as Page } : (r as Reply | undefined);
    if (reply?.page) { page = reply.page; draw(keep); }
    if (reply?.error) toast(reply.error, true);
    else if (reply?.note) toast(reply.note);
    return reply;
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true);
    return undefined;
  }
}

async function send() {
  const text = field.value.trim();
  if (!text || busy || !page?.canSend) return;
  busy = true;
  const to = replyTo;
  field.value = ""; replyTo = undefined; grow();
  if (touch) { cursor = undefined; mark(); }
  const r = await ask({ op: "send", text, ...(to && { replyTo: to.id }) }, "bottom");
  busy = false;
  if (!r || r.error) { field.value = text; replyTo = to; }
  composer();
}

const current = () => page?.messages.find((m) => m.id === cursor) ?? (page ? [...page.messages].reverse().find((m) => !m.fromMe) ?? page.messages.at(-1) : undefined);
function step(d: number) {
  const ms = page?.messages ?? [];
  if (!ms.length) return;
  const i = ms.findIndex((m) => m.id === cursor);
  const n = i < 0 ? (d < 0 ? ms.length - 1 : -1) : Math.max(0, Math.min(ms.length - 1, i + d));
  if (n < 0 || (i === ms.length - 1 && d > 0)) { cursor = undefined; mark(); toField(); return; }
  cursor = ms[n].id;
  mark();
}
function firstLink(m: PageMessage | undefined): string | undefined {
  if (!m) return;
  for (const b of m.blocks) if (b.kind !== "pre") for (const p of b.parts) if (p.href) return p.href;
  return m.cards.find((c) => c.link)?.link ?? m.link;
}
function startReply() {
  if (!page?.canSend) return;
  replyTo = current();
  reacting = undefined;
  if (replyTo) cursor = replyTo.id;
  mark(); composer(); field.focus();
}
function startReact() {
  const m = current();
  if (!m) return;
  cursor = m.id; reacting = m.id;
  mark(); composer();
}
async function react(emoji: string) {
  const id = reacting;
  reacting = undefined;
  composer();
  if (id) await ask({ op: "react", id, emoji });
  toField();
}

function run(action: string) {
  switch (action) {
    case "send": return void send();
    case "reply-to": return startReply();
    case "react": return startReact();
    case "cancel-reply": replyTo = undefined; return composer();
    case "prev-message": return step(-1);
    case "next-message": return step(1);
    case "open-link": { const u = firstLink(current()); if (u) pal.send({ op: "link", url: u }); else toast("No link in it"); return; }
    case "older": return older();
    case "copy-last": { const m = current(); const text = m ? m.blocks.map((b) => (b.kind === "pre" ? b.text : b.parts.map((p) => p.href ?? p.t).join(""))).join("\n\n") : ""; if (text) ask({ op: "copy", text }); return; }
    case "web": return void pal.send({ op: "web", ...(cursor && { message: cursor }) });
    default: return void ask({ op: "act", id: action });
  }
}

async function older() {
  if (!page?.more || loadingOlder) return;
  loadingOlder = true;
  $("older").textContent = "Loading…";
  await ask({ op: "older" }, "older");
  loadingOlder = false;
  $("older").textContent = "Older messages";
}

// ---- events -----------------------------------------------------------------------------

document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const el = (sel: string) => t.closest<HTMLElement>(sel);
  const a = el("[data-href]");
  if (a) { e.preventDefault(); pal.send({ op: "link", url: a.dataset.href }); return; }
  const f = el("[data-file]");
  if (f) { pal.send({ op: "file", id: Number(f.dataset.file) }); return; }
  const tr = el("[data-transcribe]");
  if (tr) { ask({ op: "transcribe", id: Number(tr.dataset.transcribe) }); toast("Asking Wisp for its words"); return; }
  const act = el("[data-act]");
  if (act) { run(act.dataset.act!); return; }
  const web = el("[data-web]");
  if (web) { pal.send({ op: "web", message: Number(web.dataset.web) }); return; }
  const rc = el("[data-react]");
  if (rc) { react(rc.dataset.react!); return; }
  if (el("[data-cancel-reply]")) { replyTo = undefined; composer(); toField(); return; }
  const go = el("[data-goto]");
  if (go) { cursor = Number(go.dataset.goto); mark(); return; }
  const tg = el("[data-toggle]");
  if (tg) { const id = Number(tg.dataset.toggle); if (opened.has(id)) opened.delete(id); else opened.add(id); draw("auto"); return; }
  if (el("#older")) { older(); return; }
  if (el("#jump")) { scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" }); return; }
  if (el("#send")) { send(); return; }
  const msg = el(".msg");
  if (msg && !window.getSelection()?.toString()) {
    const id = Number(msg.dataset.id);
    if (touch) { reacting = reacting === id ? undefined : id; cursor = reacting; composer(); } else cursor = id;
    mark();
  }
});

const grown = new ResizeObserver(() => { if (stick) pin(); });
grown.observe(list);
grown.observe(scroller);
scroller.addEventListener("scroll", () => {
  if (!nearBottom(40) && !loadingOlder && performance.now() - pinnedAt > 400) stick = false;
  else if (nearBottom(4)) stick = true;
  jump();
  if (scroller.scrollTop < 80 && page?.more) older();
});

// Send keeps the field focused, so the phone's keyboard stays up between messages.
$("send").addEventListener("pointerdown", (e) => e.preventDefault());
field.addEventListener("input", () => { $("send").classList.toggle("on", !!field.value.trim()); grow(); if (page?.draft?.by) $("drafted").hidden = field.value !== page.draft.text; });

document.addEventListener("keydown", (e) => {
  const cmd = e.metaKey || e.ctrlKey;
  const inField = document.activeElement === field;
  const empty = !field.value;
  if (reacting && !cmd) {
    const n = Number(e.key);
    if (n >= 1 && n <= REACTIONS.length) { e.preventDefault(); react(REACTIONS[n - 1]); return; }
  }
  if (inField && !touch && e.key === "Enter" && !e.shiftKey && !e.altKey && !cmd && !e.isComposing) { e.preventDefault(); send(); return; }
  // ⌘⌫ in a field with text deletes to the line's start, as on a Mac, and never leaves the level.
  if (inField && cmd && e.key === "Backspace" && !empty) {
    e.preventDefault();
    const at = field.selectionStart, start = field.value.lastIndexOf("\n", at - 1) + 1;
    field.setRangeText("", field.selectionStart === field.selectionEnd ? start : field.selectionStart, field.selectionEnd, "end");
    field.dispatchEvent(new Event("input"));
    return;
  }
  if (inField && cmd && e.key === "Backspace" && replyTo) { e.preventDefault(); replyTo = undefined; composer(); return; }
  if (cmd || e.altKey) return;
  const walking = !inField || (empty && !e.shiftKey);
  if (walking && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); step(e.key === "ArrowUp" ? -1 : 1); return; }
  if (!inField && cursor) {
    if (e.key === "r" && page?.canSend) { e.preventDefault(); startReply(); return; }
    if (e.key === "e") { e.preventDefault(); startReact(); return; }
    if (e.key === "o") { e.preventDefault(); run("open-link"); return; }
    if (e.key === "Enter") { e.preventDefault(); pal.send({ op: "web", message: cursor }); return; }
  }
  if (inField && !touch && empty && cursor && (e.key === "Enter")) { e.preventDefault(); pal.send({ op: "web", message: cursor }); return; }
  if (!inField && page?.canSend && e.key.length === 1) field.focus();
});

pal.onAction((id) => {
  if ((id === "prev-message" || id === "next-message") && document.activeElement === field && field.value) return;
  run(id);
});
pal.on((m) => {
  const msg = m as { op?: string; page?: Page };
  if (msg.op === "page" && msg.page) { page = msg.page; draw("auto"); }
});
pal.onShown(() => { if (page?.canSend) toField(); });

(async () => {
  const r = await ask({ op: "open" }, "bottom");
  if (r?.page?.draft && !field.value) { field.value = r.page.draft.text; composer(); }
  if (page?.canSend) toField();
  pal.ready();
})();
