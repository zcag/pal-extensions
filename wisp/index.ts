// Wisp (github.com/zcag/wisp), the owner's self-hosted inbox for WhatsApp,
// Gmail, Slack, Telegram, SMS and more, through its integration API
// (api.ts). Six palettes and a bar item over one data layer (data.ts):
// Inbox lists a Wisp view (Inbox, Updates, To do, All) with every
// account's conversations in one list; Conversations is every recent one,
// reached by name from pal's root; Conversation is a page of one
// (surface/, thread.ts) drawn the way its network draws it, to read and answer, its field filled with a reply left there as a draft; New
// Message writes to a person from Wisp's people; Search is Wisp's own
// search language; Accounts says how each connection is doing. The bar item counts unread
// per network (or per account, or in all) as coloured glyphs on one
// strip, and its popover (view.ts) is the whole inbox behind tabs. The
// event stream (live.ts) redraws the bar and an open conversation as
// messages arrive.
import { bar, effects, errorMessage, failed, hint, now, settings, state, surface, toast, truncate, view as liveView, type Accessory, type Action, type Arg, type BarCtx, type BarItem, type Ctx, type Detail, type Effect, type Extension, type Form, type Item, type LinkParams, type View, type ViewNode } from "@zcag/pal";
import * as api from "./api.ts";
import { ApiError, EXT, NotSetUp, Unreachable, accountUrl, conf, forgetPictures, log, picture, webUrl, type Account, type Conversation, type Counts, type Message, type Person, type Split } from "./api.ts";
import { cardImageUrls, page, type Page } from "./thread.ts";
import { GLYPH, SECTION_ORDER, accountOf, accounts, badgeMark, counts, drop, forgetNetworks, generation, groups, healthy, inbox, isDue, isGroup, isTodo, line, list, loadNetworks, logo, logoWithBadge, markdown, net, one, plural, preview as lastLine, sectionOf, short, tabs, until } from "./data.ts";
import * as live from "./live.ts";
import { current, landing, monogram, render as renderPopover, visible, type PopRow, type PopState } from "./view.ts";

const ITEM = "inbox";
const SETTINGS_URL = "pal://settings/extensions";
/** Rows of a list that get their picture fetched; the rest wear the network's glyph. */
const PICTURES = 60;
/** Photos of a conversation drawn inline, the newest. */
const PHOTOS = 16;
const UNREAD_MARK = new Set(["gmail", "whatsapp", "telegram"]);
/** How often an open conversation asks Wisp whether a transcript is done, and for how many rounds at most. */
const POLL_MS = 2000, POLL_ROUNDS = 45;

// Another server or token: nothing fetched applies, and the stream follows the new one.
settings.onChange(() => { drop(); forgetPictures(); forgetNetworks(); live.restart(); }, EXT);

// ---- failures ---------------------------------------------------------------------------------

const SETTINGS_ACTION: Action[] = [{ id: "settings", title: "Open Wisp settings" }];

function problemOf(e: unknown): string {
  if (e instanceof ApiError && e.status === 401) return "Wisp refused the token: make one under Accounts › Agent tokens (App of yours)";
  if (e instanceof ApiError && e.status === 403) return `Wisp refused: ${e.message}`;
  return errorMessage(e);
}

function failure(e: unknown): Item[] {
  if (e instanceof NotSetUp) return [hint(e.missing, e.missing === "url" ? "Wisp server is not set" : "Wisp token is not set", e.message, { actions: SETTINGS_ACTION, icon: GLYPH.alert })];
  if (e instanceof Unreachable) return [hint("unreachable", "Wisp is unreachable", e.message, { actions: SETTINGS_ACTION, icon: GLYPH.alert })];
  if (e instanceof ApiError && e.status === 401) return [hint("auth", "Wisp refused the token", "Make one in Wisp under Accounts › Agent tokens (App of yours) and paste it under Settings › Extensions › Wisp", { actions: SETTINGS_ACTION, icon: GLYPH.alert })];
  log(errorMessage(e));
  return [hint("error", "Wisp did not answer", errorMessage(e), { icon: GLYPH.alert })];
}
const guard = async (f: () => Promise<Item[]>): Promise<Item[]> => { try { return await f(); } catch (e) { return failure(e); } };

/** Something changed through pal: every list is stale, and the bar is told. */
function changed() {
  drop();
  bar.refresh(ITEM, EXT).catch(() => {});
}

// ---- accounts as the rows need them ---------------------------------------------------------------

type Accs = Map<number, Account>;
const accountMap = async (): Promise<Accs> => new Map((await accounts().catch(() => [] as Account[])).map((a) => [a.id, a]));
const canSend = (accs: Accs, c: Conversation) => accs.get(c.accountId)?.sendPolicy !== "none";
const accountLabel = (accs: Accs, c: Conversation) => accs.get(c.accountId)?.label ?? net(c.channel).name;

// ---- actions shared by the rows, the popover and the conversation ------------------------------------

/** 09:00 tomorrow, or `days` from now, local time. */
function morning(days = 1): string {
  const d = new Date(now());
  d.setDate(d.getDate() + days);
  d.setHours(9, 0, 0, 0);
  return d.toISOString();
}

const DONE: Record<string, string> = { read: "Marked read", unread: "Marked unread", todo: "To do", "clear-todo": "To do cleared", later: "To do tomorrow", waiting: "Waiting on them", archive: "Done", ignore: "Ignored until the next message" };

/** One write on one conversation. */
async function write(id: number, action: string, c?: Conversation): Promise<void> {
  switch (action) {
    case "read": return api.markRead(id);
    case "unread": return api.markUnread(id);
    case "todo": return c && isTodo(c) ? api.clearTodo(id) : api.todo(id);
    case "clear-todo": return api.clearTodo(id);
    case "later": return api.todo(id, { until: morning() });
    case "waiting": return api.todo(id, { waiting: true, until: morning(3) });
    case "archive": return api.archive(id);
    case "ignore": return api.archive(id, false);
  }
  throw new Error(`no action ${action}`);
}

/** A write over every id: what it was called, the last title, and what was refused. */
async function writeEach(ids: number[], action: string): Promise<{ what: string; label: string; refused: string[] }> {
  const refused: string[] = [];
  let label = "", what = DONE[action];
  for (const id of ids) {
    const c = await one(id).catch(() => undefined);
    label = c?.title ?? label;
    if (action === "todo" && c && isTodo(c)) what = DONE["clear-todo"];
    try { await write(id, action, c); } catch (e) {
      log(`${action} ${id}: ${errorMessage(e)}`);
      refused.push(`${c?.title ?? id}: ${e instanceof ApiError && e.status === 501 ? "the network has no unread mark" : problemOf(e)}`);
    }
  }
  return { what, label, refused };
}

const doneHud = (what: string, label: string, n: number) => (n > 1 ? `${what}: ${n} conversations` : `${what}: ${label}`);

/** A write over every id; the HUD says what was done, a toast names what was refused. */
async function writeAll(ids: number[], action: string): Promise<Effect> {
  const { what, label, refused } = await writeEach(ids, action);
  changed();
  if (refused.length) return toast(`Could not do it: ${what}`, refused.join("\n"), "failure");
  return { keep: true, hud: doneHud(what, label, ids.length) };
}

const pushConversation = (c: Pick<Conversation, "id" | "title">): Effect => ({ push: { extension: EXT, palette: "conversation", args: { id: c.id }, title: truncate(c.title, 32) } });

// ---- rows -----------------------------------------------------------------------------------------

const initialIcon = (name: string) => ({ image: monogram(name) });

function accessories(c: Conversation): Accessory[] {
  const a: Accessory[] = [];
  if (c.unread) a.push({ tag: String(c.unread), color: net(c.channel).color });
  else if (c.triage.state === "waiting") a.push({ tag: c.triage.until ? `waiting · ${until(c.triage.until)}` : "waiting", color: "amber" });
  else if (isTodo(c)) a.push({ tag: c.triage.until && !isDue(c) ? until(c.triage.until) : "to do", color: "amber" });
  if (c.lastMessageAt) a.push({ date: c.lastMessageAt });
  return a;
}

function rowActions(c: Conversation, send: boolean): Action[] {
  const todo = isTodo(c);
  return [
    { id: "open", title: "Open the conversation" },
    { id: c.unread ? "read" : "unread", title: c.unread ? "Mark read" : "Mark unread", shortcut: "cmd+enter", multi: true },
    ...(send ? [{ id: "reply", title: "Send a message", shortcut: "cmd+shift+r", args: true as const }] : []),
    { id: todo ? "clear-todo" : "todo", title: todo ? "Clear the To do" : "To do", shortcut: "cmd+t", multi: true },
    { id: "later", title: "To do tomorrow morning", shortcut: "cmd+shift+t", multi: true },
    { id: "waiting", title: "Waiting on them (a To do again in 3 days)", shortcut: "cmd+shift+w", multi: true },
    { id: "archive", title: "Done (archive)", shortcut: "cmd+e", multi: true },
    ...(c.unread ? [{ id: "ignore", title: "Ignore until the next message", shortcut: "cmd+shift+i", multi: true } as Action] : []),
    { id: "web", title: "Open in Wisp", shortcut: "cmd+o", multi: true },
    { id: "copy", title: "Copy the last message", shortcut: "cmd+c" },
  ];
}

const ARGS: Arg[] = [{ id: "text", placeholder: "Message", required: true }];

async function conversationRow(c: Conversation, accs: Accs, pic: boolean, section?: string): Promise<Item> {
  const n = net(c.channel);
  const avatar = pic ? await picture(c.avatar) : undefined;
  const send = canSend(accs, c);
  return {
    id: String(c.id),
    name: c.title,
    subtitle: truncate(lastLine(c), 110),
    icon: avatar ? { image: avatar } : pic ? initialIcon(c.title) : { glyph: n.glyph, color: n.tile },
    keywords: [n.name, accountLabel(accs, c), ...(isGroup(c) ? ["group"] : [])],
    section,
    accessories: accessories(c),
    ...(!c.unread && !isTodo(c) && { quiet: true }),
    ...(send && { args: ARGS }),
    actions: rowActions(c, send),
  };
}

/** The rows, under Wisp's sections in its order (a due To do first) when `sectioned`, newest first inside each. */
async function rows(cs: Conversation[], sectioned: boolean): Promise<Item[]> {
  const accs = await accountMap();
  const order = sectioned ? SECTION_ORDER.flatMap((s) => cs.filter((c) => sectionOf(c) === s)) : cs;
  return Promise.all(order.map((c, i) => conversationRow(c, accs, i < PICTURES, sectioned ? sectionOf(c) : undefined)));
}

const photosOf = (msgs: Message[]) => msgs.flatMap((m) => m.attachments.filter((a) => (a.kind === "image" || a.kind === "sticker") && a.url)).slice(-PHOTOS);

/** The pane: the account and the state over the latest messages. */
async function pane(id: number): Promise<Detail> {
  const [{ conversation: c, messages }, accs] = await Promise.all([api.messages(id, { limit: 8 }), accountMap()]);
  const images: Record<number, string> = {};
  await Promise.all(photosOf(messages).map(async (a) => { const d = await picture(a.url, api.PHOTO_PX); if (d) images[a.id] = d; }));
  const chips: Detail["chips"] = [];
  if (c.unread) chips.push({ text: `${plural(c.unread, "message")} unread`, color: net(c.channel).color });
  if (isTodo(c)) chips.push({ text: c.triage.state === "waiting" ? "Waiting on them" : c.triage.until && !isDue(c) ? `To do ${until(c.triage.until)}` : "To do", color: "amber" });
  return {
    caption: [net(c.channel).name, accountLabel(accs, c), isGroup(c) ? c.kind : undefined].filter(Boolean).join(" · "),
    title: c.title,
    ...(chips.length && { chips }),
    markdown: (messages.length ? markdown(messages, images) : "_No messages yet_"),
    metadata: [{ label: "Open", link: { text: "In Wisp", href: webUrl(c.id) } }],
  };
}

async function pickConversation(id: number, action: string | undefined, ctx?: Ctx): Promise<Effect> {
  const ids = (ctx?.ids ?? [String(id)]).map(Number);
  switch (action) {
    case undefined: case "open": return pushConversation(await one(id));
    case "reply": case "send": {
      const text = String(ctx?.values?.text ?? "").trim();
      if (!text) return pushConversation(await one(id));
      try { await api.send(id, text); } catch (e) { return failed("send it", problemOf(e)); }
      changed();
      return toast("Sent", `${(await one(id).catch(() => undefined))?.title ?? ""}: ${truncate(text, 60)}`);
    }
    case "web": return { open: ids.map((x) => webUrl(x)) };
    case "copy": {
      const { messages } = await api.messages(id, { limit: 1 });
      return messages[0] ? { copy: messages[0].text || line(messages[0]) } : toast("No message to copy", undefined, "failure");
    }
  }
  return writeAll(ids, action);
}

const pickHint = (id: string): Effect | void => (["hint:url", "hint:token", "hint:auth", "hint:unreachable"].includes(id) ? { open: SETTINGS_URL } : undefined);

// ---- the inbox palette ----------------------------------------------------------------------------

const VIEWS = [
  { id: "inbox", title: "Inbox" },
  { id: "todo", title: "To do" },
  { id: "all", title: "All" },
] as const;
type ViewId = (typeof VIEWS)[number]["id"];
const EMPTY: Record<ViewId, [string, string]> = {
  inbox: ["Inbox zero", "Nothing unread and no To do due"],
  todo: ["No To dos", "cmd+t on a conversation makes it one"],
  all: ["No conversations", "Wisp has none yet"],
};

async function inboxRows(ctx?: Ctx): Promise<Item[]> {
  hook();
  await loadNetworks(!!ctx?.refresh);
  live.start();
  const v = (VIEWS.some((x) => x.id === ctx?.filter) ? ctx!.filter : "inbox") as ViewId;
  const cs = await list(v, !!ctx?.refresh);
  if (!cs.length) return [hint("empty", EMPTY[v][0], EMPTY[v][1], { icon: GLYPH.read })];
  return rows(cs, v === "inbox" || v === "all");
}

async function conversationRows(ctx?: Ctx): Promise<Item[]> {
  hook();
  live.start();
  const cs = await list("all", !!ctx?.refresh);
  return cs.length ? rows(cs, false) : [hint("empty", EMPTY.all[0], EMPTY.all[1], { icon: GLYPH.read })];
}

// ---- new message: a person, then the account to write from ------------------------------------------------

const folks = new Map<string, Person>();

async function peopleRows(query = "", ctx?: Ctx): Promise<Item[]> {
  const found = await api.people(query.trim(), 30);
  folks.clear();
  const items = await Promise.all(found.map(async (p): Promise<Item> => {
    folks.set(`p${p.id}`, p);
    const avatar = await picture(p.avatar);
    return {
      id: `p${p.id}`,
      name: p.name,
      subtitle: [p.channels.map((c) => net(c).name).join(", "), p.lastPreview && truncate((p.lastFromMe ? "You: " : "") + p.lastPreview, 80)].filter(Boolean).join(" · "),
      icon: avatar ? { image: avatar } : initialIcon(p.name),
      keywords: p.channels.map((c) => net(c).name),
      accessories: [...(p.unread ? [{ tag: String(p.unread), color: "blue" as const }] : []), ...(p.lastMessageAt ? [{ date: p.lastMessageAt }] : [])],
      actions: [{ id: "write", title: `Write to ${p.name}` }, { id: "web", title: "Open in Wisp", shortcut: "cmd+o" }],
    };
  }));
  const out = items.length ? items : [hint("none", query.trim() ? "Nobody by that name" : "No people yet", "Wisp's people are everyone you have talked with, on every network", { icon: GLYPH.person })];
  ctx?.partial?.(out);
  return out;
}

const via = (r: api.Reach) => `${r.accountId}|${r.conversationId ?? ""}|${r.address}`;

function writeForm(p: Person, reach: api.Reach[], errors?: Record<string, string>, text = ""): Form {
  const first = reach.find((r) => r.conversationId) ?? reach[0];
  return {
    id: `p${p.id}`,
    title: `Write to ${p.name}`,
    fields: [
      { kind: "select", id: "via", label: "From", default: via(first), options: reach.map((r) => ({ id: via(r), title: `${net(r.channel).name} (${r.account}) · ${r.address}${r.conversationId ? "" : " · a new conversation"}` })) },
      { kind: "textarea", id: "text", label: "Message", required: true, default: text, placeholder: `To ${p.name}` },
    ],
    submit: { id: "compose", title: "Send" },
    errors,
  };
}

async function pickPerson(id: string, action: string | undefined, ctx?: Ctx): Promise<Effect> {
  const pid = Number(id.slice(1));
  if (action === "web") return { open: `${api.base()}/people/${pid}` };
  const p = await api.person(pid);
  const reach = p.reach.filter((r) => r.canSend);
  if (!reach.length) return toast(`Nothing can write to ${p.name}`, "No account of yours that lets you send reaches them", "failure");
  if (action !== "compose") return reach.length === 1 && reach[0].conversationId ? pushConversation({ id: reach[0].conversationId, title: p.name }) : { form: writeForm(p, reach) };
  const text = String(ctx?.values?.text ?? "").trim();
  const r = reach.find((x) => via(x) === String(ctx?.values?.via ?? "")) ?? reach[0];
  if (!text) return { form: writeForm(p, reach, { text: "Required" }) };
  try {
    const conv = r.conversationId ?? (await api.compose(r.accountId, r.address, text)).conversationId;
    if (r.conversationId) await api.send(r.conversationId, text);
    changed();
    return conv ? { ...pushConversation({ id: conv, title: p.name }), hud: `Sent to ${p.name}` } : { hud: `Sent to ${p.name}` };
  } catch (e) { return { form: writeForm(p, reach, { text: problemOf(e) }, text) }; }
}

// ---- search -------------------------------------------------------------------------------------------

const hits = new Map<string, api.Hit>();
let searchSeq = 0, lastSearch: Item[] = [];

async function searchRows(query = "", ctx?: Ctx): Promise<Item[]> {
  const q = query.trim();
  if (q.length < 2) return [hint("search", "Search Wisp", "Words from any message on every account; from:, in:whatsapp, is:unread, has:attachment, after:7d and \"phrases\" work as in Wisp", { icon: GLYPH.search })];
  const seq = ++searchSeq;
  const found = await api.search(q, 60);
  if (seq !== searchSeq) return lastSearch;
  hits.clear();
  const items = found.hits.map((h): Item => {
    const id = `${h.conversationId}:${h.message.id}`;
    hits.set(id, h);
    const n = net(h.channel);
    const who = h.message.fromMe ? "You" : h.message.sender.name;
    return {
      id,
      name: truncate(line(h.message), 110) || "(no text)",
      subtitle: who && who !== h.conversationTitle ? `${who} in ${h.conversationTitle}` : h.conversationTitle,
      icon: { glyph: n.glyph, color: n.tile },
      keywords: [h.conversationTitle, who, n.name],
      accessories: [{ date: h.message.sentAt }],
      actions: [
        { id: "open", title: "Open the conversation" },
        { id: "web", title: "Open in Wisp at this message", shortcut: "cmd+o" },
        { id: "copy", title: "Copy the message", shortcut: "cmd+c", multi: true },
      ],
    };
  });
  const bad = found.invalid.length ? [hint("invalid", `Not understood: ${found.invalid.join(", ")}`, "Wisp searched without them")] : [];
  lastSearch = items.length ? [...bad, ...items] : [...bad, hint("none", "Nothing found", `No message matches ${q}`, { icon: GLYPH.search })];
  ctx?.partial?.(lastSearch);
  return lastSearch;
}

function pickHit(id: string, action: string | undefined, ctx?: Ctx): Effect | Promise<Effect> {
  if (action === "copy") return { copy: (ctx?.ids ?? [id]).map((x) => hits.get(x)?.message.text ?? "").filter(Boolean).join("\n") };
  const h = hits.get(id);
  if (!h) return { keep: true };
  if (action === "web") return { open: webUrl(h.conversationId, h.message.id) };
  return pushConversation({ id: h.conversationId, title: h.conversationTitle });
}

// ---- accounts ---------------------------------------------------------------------------------------------

const STATE: Record<string, { tag: string; color: "green" | "amber" | "red" | "grey" | "blue" }> = {
  connected: { tag: "connected", color: "green" }, syncing: { tag: "syncing", color: "blue" }, starting: { tag: "starting", color: "blue" },
  setup: { tag: "needs setup", color: "amber" }, degraded: { tag: "degraded", color: "amber" }, disconnected: { tag: "disconnected", color: "red" },
  error: { tag: "error", color: "red" }, stopped: { tag: "stopped", color: "grey" },
};

async function accountRows(ctx?: Ctx): Promise<Item[]> {
  const list = await accounts(!!ctx?.refresh);
  if (!list.length) return [hint("none", "No accounts", "Add one in Wisp")];
  return list.map((a): Item => {
    const n = net(a.channel), s = a.enabled ? STATE[a.state] ?? { tag: a.state, color: "grey" as const } : { tag: "off", color: "grey" as const };
    return {
      id: String(a.id),
      name: a.label,
      subtitle: [n.name, a.identity, a.detail].filter(Boolean).join(" · "),
      icon: { glyph: n.glyph, color: n.tile },
      keywords: [n.name, a.channel],
      section: a.enabled && !healthy(a) ? "Needs attention" : "Accounts",
      accessories: [...(a.unread ? [{ tag: String(a.unread), color: n.color }] : []), { tag: s.tag, color: s.color }],
      actions: [{ id: "open", title: "Open in Wisp" }, { id: "inbox", title: "Its inbox in Wisp", shortcut: "cmd+o" }],
    };
  }).sort((a, b) => (a.section === b.section ? 0 : a.section === "Needs attention" ? -1 : 1));
}

// ---- the conversation view -----------------------------------------------------------------------------

/** Per open conversation: what was fetched for it. */
type Open = {
  id: number; messages: Message[]; next?: string; c?: Conversation; problem?: string; readSent?: boolean; draft?: api.Draft; avatar?: string;
  faces: Record<string, string>; photos: Record<number, string>; cardImages: Record<string, string>;
  /** Opened to look, not to read: a preview leaves it unread. */
  peek?: boolean;
  /** Open in the bar's popover. */
  compact?: boolean;
  /** Asked this open: a message whose transcript is on its way. */
  transcribing?: number; poll?: ReturnType<typeof setTimeout>; rounds?: number;
};
const opened = new Map<number, Open>();
/** Senders' pictures fetched for one page, the most recent senders first. */
const FACES = 40, CARD_IMAGES = 8;

type Args = { id?: unknown; peek?: unknown };
const idOf = (ctx?: Ctx): number | undefined => { const n = Number((ctx?.args as Args | undefined)?.id); return Number.isFinite(n) && n > 0 ? n : undefined; };
function openOf(id: number, ctx?: Ctx): Open {
  let o = opened.get(id);
  if (!o) { o = { id, messages: [], faces: {}, photos: {}, cardImages: {} }; opened.set(id, o); }
  if (ctx?.args) o.peek = !!(ctx.args as Args).peek;
  return o;
}

async function load(o: Open, older = false) {
  const page = await api.messages(o.id, { limit: 40, cursor: older ? o.next : undefined });
  o.c = page.conversation;
  const have = new Set(o.messages.map((m) => m.id)), got = new Set(page.messages.map((m) => m.id));
  const start = page.messages.length ? Date.parse(page.messages[0].sentAt) : Infinity;
  const kept = older ? [] : o.messages.filter((m) => !got.has(m.id) && Date.parse(m.sentAt) < start);
  o.messages = older ? [...page.messages.filter((m) => !have.has(m.id)), ...o.messages] : [...kept, ...page.messages];
  if (older || !kept.length) o.next = page.next;
  o.problem = undefined;
  const faces = [...new Set(o.messages.map((m) => m.sender.avatar).reverse().filter((x): x is string => !!x && !o.faces[x]))].slice(0, FACES);
  const [avatar] = await Promise.all([
    picture(o.c.avatar),
    api.draftOf(o.id).then((d) => { o.draft = d; }, () => {}),
    ...photosOf(o.messages).filter((a) => !o.photos[a.id]).map(async (a) => { const d = await picture(a.url, api.PHOTO_PX); if (d) o.photos[a.id] = d; }),
    ...faces.map(async (f) => { const d = await picture(f); if (d) o.faces[f] = d; }),
    ...cardImageUrls(o.messages).slice(-CARD_IMAGES).filter((u) => !o.cardImages[u]).map(async (u) => { const d = await api.webPicture(u); if (d) o.cardImages[u] = d; }),
  ]);
  o.avatar = avatar as string | undefined;
}

async function pageOf(o: Open): Promise<Page> {
  const accs = await accountMap();
  const c = o.c ?? ({ id: o.id, accountId: 0, channel: "", kind: "direct", title: "Conversation", lastPreview: "", lastFromMe: false, unread: 0, counted: true, triage: { state: "inbox" }, inInbox: true } as Conversation);
  return page({
    c, messages: o.messages, account: accountLabel(accs, c), network: { name: net(c.channel).name }, canSend: !!o.c && canSend(accs, c),
    canUnread: UNREAD_MARK.has(c.channel), more: !!o.next, now: now(), avatar: o.avatar, faces: o.faces, photos: o.photos, cardImages: o.cardImages,
    ...(o.draft && { draft: { text: o.draft.text, ...(o.draft.by && { by: o.draft.by }) } }),
    ...(o.problem && { problem: o.problem }), ...(o.peek && { peek: true }), ...(o.transcribing && { transcribing: o.transcribing }),
  });
}

function conversationActions(c?: Conversation, canSendHere = false): Action[] {
  const todo = !!c && isTodo(c);
  return [
    ...(canSendHere ? [{ id: "send", title: "Send" }] : []),
    { id: "web", title: "Open in Wisp", shortcut: "cmd+o" },
    { id: "todo", title: todo ? "Clear the To do" : "To do", shortcut: "cmd+t" },
    { id: "later", title: "To do tomorrow morning", shortcut: "cmd+shift+t" },
    { id: "waiting", title: "Waiting on them (a To do again in 3 days)", shortcut: "cmd+shift+w" },
    { id: "archive", title: "Done (archive)", shortcut: "cmd+e" },
    ...(c && (UNREAD_MARK.has(c.channel) || c.unread) ? [{ id: c.unread ? "read" : "unread", title: c.unread ? "Mark read" : "Mark unread", shortcut: "cmd+u" }] : []),
    { id: "reply-to", title: "Reply to the selected message", shortcut: "cmd+r" },
    { id: "react", title: "React to the selected message", shortcut: "cmd+shift+e" },
    { id: "open-link", title: "Open the selected message's link", shortcut: "cmd+l" },
    { id: "copy-last", title: "Copy the selected message", shortcut: "cmd+shift+c" },
    { id: "prev-message", title: "Previous message", shortcut: "cmd+up" },
    { id: "next-message", title: "Next message", shortcut: "cmd+down" },
    { id: "older", title: "Older messages", shortcut: "cmd+[" },
  ];
}

/** The page's height in the bar's popover, which is as tall as its content and a page has none of its own. */
const POPOVER_PAGE_H = 560;
const PAGE: ViewNode = { type: "surface", src: "surface/index.html" };

async function conversationLevel(id: number, c?: Conversation, compact?: boolean): Promise<View> {
  const send = !!c && canSend(await accountMap(), c);
  const tree: ViewNode = compact ? { type: "stack", direction: "column", height: POPOVER_PAGE_H, children: [PAGE] } : PAGE;
  return { title: truncate(c?.title ?? "Conversation", 48), id: String(id), keys: "actions", tree, actions: conversationActions(c, send), touch: { tree: PAGE } };
}

async function conversationView(ctx?: Ctx): Promise<View> {
  hook();
  const id = idOf(ctx) ?? (await list("inbox").catch(() => [] as Conversation[]))[0]?.id;
  if (!id) return { title: "Wisp", id: "none", keys: "actions", tree: { type: "text", value: "Nothing to open: the inbox is empty", style: "muted", size: "sm" }, actions: [{ id: "web", title: "Open Wisp", shortcut: "cmd+o" }] };
  const o = openOf(id, ctx);
  o.compact = !!ctx?.compact;
  return conversationLevel(id, o.c ?? (await one(id).catch(() => undefined)), o.compact);
}

/** Opening is reading, as in Wisp: once per open, unless it is a preview or the setting says not to. */
function readOnOpen(o: Open) {
  if (!o.c?.unread || o.peek || conf().read_on_open === false || o.readSent) return;
  o.readSent = true;
  api.markRead(o.id).then(async () => {
    changed();
    if (o.c) o.c = { ...o.c, unread: 0 };
    await redrawOpen(o.id);
  }).catch((e) => log(`read on open ${o.id}: ${errorMessage(e)}`));
}

/** Every open page of this conversation drawn again, and its level's actions, from what was fetched. */
async function redrawOpen(id: number, refetch = false) {
  const o = opened.get(id);
  if (!o) return;
  if (refetch) { try { await load(o); } catch (e) { o.problem = problemOf(e); } }
  if (!liveView.open().some((ev) => ev.extension === EXT && ev.palette === "conversation" && ev.id === String(id))) return;
  const target = { palette: "conversation", id: String(id) };
  surface.post({ op: "page", page: await pageOf(o) }, target).catch(() => {});
  liveView.update(await conversationLevel(id, o.c, o.compact), target).catch(() => {});
}

/** While Wisp transcribes a message the page asked for, ask again every POLL_MS and draw its words when they come. */
function poll(o: Open) {
  clearTimeout(o.poll);
  if (!o.transcribing) return;
  if ((o.rounds = (o.rounds ?? 0) + 1) > POLL_ROUNDS) { o.transcribing = undefined; return; }
  o.poll = setTimeout(async () => {
    if (!opened.has(o.id)) return;
    try { await load(o); } catch { /* the next round */ }
    if (o.messages.find((m) => m.id === o.transcribing)?.transcript) o.transcribing = undefined;
    await redrawOpen(o.id);
    poll(o);
  }, POLL_MS);
}

/** A link from the page, opened by the system: an Effect cannot travel back over `pal.send`. */
function openOutside(url: string) {
  if (!/^(https?:|mailto:|tel:)/i.test(url)) return;
  const argv = process.env.PAL_OPEN_URL ? [process.env.PAL_OPEN_URL, url] : process.platform === "darwin" ? ["open", url] : ["xdg-open", url];
  Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
}
async function copyOut(text: string): Promise<boolean> {
  const argv = process.platform === "darwin" ? ["pbcopy"] : Bun.which("wl-copy") ? ["wl-copy"] : Bun.which("xclip") ? ["xclip", "-selection", "clipboard"] : undefined;
  if (!argv) return false;
  const p = Bun.spawn(argv, { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
  p.stdin.write(text);
  await p.stdin.end();
  return (await p.exited) === 0;
}

type PageMsg = { op?: string; text?: string; replyTo?: number; id?: number | string; emoji?: string; url?: string; message?: number };
type PageReply = { page?: Page; note?: string; error?: string } | undefined;

async function conversationMessage(raw: unknown, ctx?: Ctx): Promise<PageReply> {
  const msg = (raw ?? {}) as PageMsg;
  const id = idOf(ctx);
  if (!id) return { error: "No conversation to open" };
  const o = openOf(id, ctx);
  const fresh = async (extra: Omit<NonNullable<PageReply>, "page"> = {}): Promise<PageReply> => ({ page: await pageOf(o), ...extra });
  switch (msg.op) {
    case "open":
      hook();
      try { await load(o); } catch (e) { o.problem = problemOf(e); }
      readOnOpen(o);
      if (o.c) liveView.update(await conversationLevel(id, o.c, o.compact), { palette: "conversation", id: String(id) }).catch(() => {});
      return fresh();
    case "older":
      if (!o.next) return fresh();
      try { await load(o, true); } catch (e) { return { error: `Could not fetch older messages: ${problemOf(e)}` }; }
      return fresh();
    case "send": {
      const text = String(msg.text ?? "").trim();
      if (!text) return;
      try { await api.send(id, text, msg.replyTo); } catch (e) { return { error: `Could not send it: ${problemOf(e)}` }; }
      o.draft = undefined;
      changed();
      try { await load(o); } catch { /* the stream brings it */ }
      return fresh();
    }
    case "act": {
      const action = String(msg.id ?? "");
      if (!DONE[action]) return { error: `No action ${action}` };
      const r = await writeAll([id], action);
      if (r.toast) return { error: [r.toast.title, r.toast.message].filter(Boolean).join(": ") };
      if (action === "unread") o.readSent = true;
      try { await load(o); } catch { /* keep what is shown */ }
      liveView.update(await conversationLevel(id, o.c, o.compact), { palette: "conversation", id: String(id) }).catch(() => {});
      return fresh({ note: DONE[action === "todo" && r.hud?.startsWith(DONE["clear-todo"]) ? "clear-todo" : action] });
    }
    case "react": {
      const m = o.messages.find((x) => x.id === Number(msg.id));
      if (!m) return;
      const emoji = String(msg.emoji ?? ""), mine = m.reactions.find((r) => r.fromMe)?.emoji;
      try { if (emoji && emoji !== mine) await api.react(m.id, emoji); else if (mine) await api.unreact(m.id, mine); } catch (e) { return { error: `Could not react: ${problemOf(e)}` }; }
      try { await load(o); } catch { /* the stream brings it */ }
      return fresh({ note: emoji && emoji !== mine ? `Reacted ${emoji}` : "Reaction taken back" });
    }
    case "transcribe": {
      const mid = Number(msg.id);
      try { await api.transcribe(mid); } catch (e) { return { error: `Could not transcribe it: ${problemOf(e)}` }; }
      o.transcribing = mid; o.rounds = 0; poll(o);
      return fresh({ note: "Transcribing" });
    }
    case "link": if (msg.url) openOutside(String(msg.url)); return;
    case "web": openOutside(webUrl(id, msg.message ? Number(msg.message) : undefined)); return;
    case "file": {
      const hit = o.messages.flatMap((m) => m.attachments.map((a) => ({ m, a }))).find(({ a }) => a.id === Number(msg.id));
      const doc = hit?.a.mime.startsWith("application/vnd.google-apps") ? /https:\/\/(docs|drive)\.google\.com\/[^\s)]+/.exec(hit.m.text)?.[0] : undefined;
      openOutside(doc ?? webUrl(id, hit?.m.id));
      return;
    }
    case "copy": return (await copyOut(String(msg.text ?? ""))) ? { note: "Copied" } : { error: "No clipboard tool found" };
  }
  return { error: `Unknown request ${String(msg.op)}` };
}

/** The keys a level of the conversation answers with no page in front (an app before surfaces, a test): Wisp. */
async function conversationPick(viewId: string, action: string): Promise<Effect> {
  const id = Number(viewId);
  if (action === "web" || !Number.isFinite(id)) return { open: webUrl(Number.isFinite(id) ? id : undefined) };
  if (!DONE[action]) return { keep: true };
  const r = await writeAll([id], action);
  if (!r.toast) await redrawOpen(id, true);
  return r;
}

// ---- live: the stream redraws the bar and the open conversations --------------------------------------------

let hooked = false, busy = false, again = false;
const touched = new Set<number>();

/** What the stream said moved, fetched again: the bar, and the open conversations it named. Events during a round make one more round. */
async function follow() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    do {
      again = false;
      drop();
      const ids = [...touched];
      touched.clear();
      bar.update(ITEM, await renderBar(), EXT).catch(() => {});
      for (const id of ids) { const o = opened.get(id); if (o) { o.readSent = false; await redrawOpen(id, true); } }
    } while (again);
  } finally { busy = false; }
}

function hook() {
  if (hooked) return;
  hooked = true;
  live.listen((ev) => {
    if (ev.type === "message.new" || ev.type === "todo.due") touched.add(ev.data.conversationId);
    follow().catch((e) => log(`follow: ${errorMessage(e)}`));
  });
  liveView.onHidden((ev) => {
    if (ev.palette !== "conversation" || !ev.id || liveView.open().some((o) => o.id === ev.id)) return;
    clearTimeout(opened.get(Number(ev.id))?.poll);
    opened.delete(Number(ev.id));
  }, EXT);
}

// ---- the bar item ----------------------------------------------------------------------------------------------

/** `look`: mono (solid marks and counts in the bar's own ink, the @ red), capsule (the same marks on a faint capsule), colour (each network's logo and count in its colours), glyphs (the font's marks in the networks' colours). */
type Look = "mono" | "capsule" | "colour" | "glyphs";
type BarSettings = { split?: Split; uncounted?: boolean; look?: Look };
let barConf: BarSettings = {};
let tab = "all", cursor: number | undefined, replying: number | undefined, draft: string | undefined, allRead = false, allTabs = false;
/** What the bar draws from: the Inbox's rows, the counts, the accounts, and the To dos dated for later. */
let last: { rows: Conversation[]; counts?: Counts; accs: Account[]; later?: number; problem?: string } = { rows: [], accs: [] };

async function popRows(cs: Conversation[]): Promise<PopRow[]> {
  return Promise.all(cs.map(async (c): Promise<PopRow> => {
    const n = net(c.channel);
    return {
      id: c.id, title: c.title, line: lastLine(c), time: short(c.lastMessageAt), n: c.unread, channel: c.channel, glyph: n.glyph, color: n.color,
      group: isGroup(c), avatar: await picture(c.avatar), ...(c.badge && { badge: badgeMark(c.badge).image }),
      ...(isTodo(c) && !c.unread && { todo: c.triage.state === "waiting" ? "waiting" : "to do" }),
      ...(isTodo(c) && !!c.unread && { kept: true as const }),
    };
  }));
}

/** The popover as `last` has it once its pictures are in: a write or a fetch landing meanwhile is drawn, never the rows from before it. */
async function popState(): Promise<PopState> {
  let at: typeof last, rows: PopRow[];
  do { at = last; rows = await popRows(at.rows); } while (at !== last);
  const t = tabs(last.rows, last.counts);
  if (tab !== "all" && !t.some((x) => x.id === tab)) tab = "all";
  if (replying && !rows.some((r) => r.id === replying)) { replying = undefined; draft = undefined; }
  const st: PopState = { rows, tabs: t, tab, cursor, replying, draft, allRead, allTabs, undo: !!undoable(), later: last.later ?? 0, problem: last.problem, trouble: last.accs.filter((a) => !healthy(a)).map((a) => ({ id: a.id, label: a.label, glyph: net(a.channel).glyph, state: a.state, detail: a.detail })) };
  cursor = current(st)?.id;
  return { ...st, cursor };
}

// ---- a write from the popover, drawn before Wisp answers (a mark read waits on the network) --------------

type Guess = (c: Conversation) => Conversation | undefined;
/**
 * Each guess until a fetch started at or after `until` (the generation once Wisp answered) has landed: one in flight
 * from before still has the old row. `d` is what it moves its account's unread by (and the total when `total`, a badge's
 * when `badge`), from the counts as they were when it was made (`before`).
 */
type Pending = { guess: Guess; until?: number; account: number; d: number; total: boolean; badge?: string; before: { account: number; total: number; badge: number } };
const guessed = new Map<number, Pending>();
/** The counts as Wisp last gave them, before any guess. */
let raw: Counts | undefined;

/** What `action` makes of `c` in the Inbox (undefined: it leaves it), fixed now so it gives the same over a row Wisp already changed. */
function guessOf(c: Conversation, action: string): Guess | undefined {
  switch (action) {
    case "read": return (x) => ({ ...x, unread: 0 });
    case "unread": return (x) => ({ ...x, unread: Math.max(1, x.unread) });
    case "todo": { const state = isTodo(c) ? "inbox" : "todo"; return (x) => ({ ...x, triage: { state } }); }
    case "later": case "waiting": case "archive": case "ignore": return () => undefined;
  }
}

/** The rows and counts with every pending guess laid over them. A count is held at what the guesses make of it until Wisp's moves past that. */
function overlay(rows: Conversation[], c: Counts | undefined): { rows: Conversation[]; counts?: Counts } {
  if (!guessed.size) return { rows, counts: c };
  const out = rows.flatMap((r) => { const p = guessed.get(r.id); const g = p ? p.guess(r) : r; return g ? [g] : []; });
  const counts = c && structuredClone(c);
  if (!counts) return { rows: out, counts };
  const hold = (now: number, ps: Pending[], before: (p: Pending) => number) => {
    const d = ps.reduce((n, p) => n + p.d, 0);
    if (!d) return now;
    const want = Math.max(0, Math.min(...ps.map(before)) + d);
    return d < 0 ? Math.min(now, want) : Math.max(now, want);
  };
  const ps = [...guessed.values()].filter((p) => p.d);
  for (const a of counts.accounts) {
    const mine = ps.filter((p) => p.account === a.id);
    if (mine.length) a.unread = hold(a.unread, mine, (p) => p.before.account);
  }
  const totals = ps.filter((p) => p.total);
  if (totals.length) counts.unread = hold(counts.unread, totals, (p) => p.before.total);
  for (const b of counts.badges ?? []) {
    const mine = ps.filter((p) => p.badge === b.key);
    if (!mine.length) continue;
    const was = b.unread;
    b.unread = hold(b.unread, mine, (p) => p.before.badge);
    for (const x of b.accounts) if (mine.some((p) => p.account === x.id)) x.unread = Math.max(0, x.unread + b.unread - was);
  }
  return { rows: out, counts };
}

/** A guess for `c` with what it moves in the counts, read from them now. */
function pending(c: Conversation, guess: Guess): Pending {
  const g = guess(c), d = g ? Math.sign(g.unread) - Math.sign(c.unread) : 0;
  const a = raw?.accounts.find((x) => x.id === c.accountId);
  const badges = c.badge && !isGroup(c) ? (raw?.badges ?? []).filter((b) => b.accounts.some((x) => x.id === c.accountId)) : [];
  const badge = badges.length === 1 ? badges[0] : undefined;
  return {
    guess, account: c.accountId, d: c.counted ? d : 0, total: !!a?.counted && c.triage.state === "inbox", badge: badge?.key,
    before: { account: a?.unread ?? 0, total: raw?.unread ?? 0, badge: badge?.unread ?? 0 },
  };
}

/** The cursor's row was long-pressed: Reply opens the conversation, whose field is at the thumb, not the search row's. */
let held = false;
/** The last write by touch, for `UNDO_MS`: its row as it was, where it was, and what takes it back. */
const UNDO_MS = 8000;
let undo: { at: number; row: Conversation; index: number; back: () => Promise<void> } | undefined;
const undoable = () => (undo && now() - undo.at < UNDO_MS ? undo : undefined);

/** The To do a row had, its time and place with it; none clears it, which also takes it out of the archive. */
function asItWas({ id, triage: { state, until, place } }: Conversation) {
  if (state !== "todo" && state !== "waiting") return api.clearTodo(id);
  return api.todo(id, { until, waiting: state === "waiting" || undefined, place: place && { placeId: place.placeId, leave: place.leave } });
}

function keepForUndo(id: number, action: string) {
  const index = last.rows.findIndex((r) => r.id === id), row = last.rows[index];
  undo = row && { at: now(), row, index, back: () => (action === "read" ? api.markUnread(id) : asItWas(row)) };
  if (undo) setTimeout(() => { if (!undoable()) changed(); }, UNDO_MS + 50);
}

async function takeBack(): Promise<Effect> {
  const u = undoable();
  undo = undefined;
  if (!u) return redrawPop();
  const { row, back } = u;
  const rows = last.rows.filter((r) => r.id !== row.id);
  rows.splice(u.index, 0, row);
  last = { ...last, rows };
  const entry: Pending = { ...pending(row, () => row), d: 0 };
  guessed.set(row.id, entry);
  lastWrite = lastWrite.then(back).catch((e) => { effects.run({ hud: `Could not undo: ${problemOf(e)}` }).catch(() => {}); }).finally(() => { changed(); entry.until = generation(); });
  return redrawPop();
}

/** The write under way, so an undo reaches Wisp after what it undoes. */
let lastWrite: Promise<unknown> = Promise.resolve();

/** The popover's write: drawn at once with the cursor on the row that takes the acted one's place, sent in the background. */
async function writeFromPop(ids: number[], action: string, cur: PopRow, before: PopState): Promise<Effect> {
  for (const id of ids) {
    const c = last.rows.find((r) => r.id === id), guess = c && guessOf(c, action);
    if (c && guess) guessed.set(id, pending(c, guess));
  }
  const mine = ids.map((id) => guessed.get(id));
  last = { ...last, ...overlay(last.rows, raw) };
  const what = action === "todo" && (cur.todo || cur.kept) ? DONE["clear-todo"] : DONE[action];
  lastWrite = writeEach(ids, action).then(({ what, refused }) => {
    if (refused.length) effects.run({ hud: `Could not do it: ${what}: ${refused.join("; ")}` }).catch(() => {});
  }).finally(() => {
    changed();
    for (const e of mine) if (e) e.until = generation();
  });
  const after = await popState();
  cursor = landing(before, after, cur.id);
  return { keep: true, view: renderPopover({ ...after, cursor }), hud: doneHud(what, cur.title, ids.length) };
}

async function fetchBar(refresh: boolean) {
  try {
    const g = generation();
    const [c, rows, accs, todos] = await Promise.all([counts(refresh), inbox(refresh), accounts(refresh), list("todo", refresh), loadNetworks()]);
    for (const [id, e] of guessed) if (e.until !== undefined && e.until <= g) guessed.delete(id);
    raw = c;
    last = { ...overlay(rows, c), accs, later: todos.filter((t) => !isDue(t)).length };
  } catch (e) {
    last = { ...last, problem: problemOf(e) };
    if (e instanceof NotSetUp) last = { rows: [], accs: [], problem: e.message };
    throw e;
  }
}

/** The facts the manifest's rules and anyone's states read: `wisp/unread`, `wisp/todo`, `wisp/badged`, `wisp/trouble`. */
function facts(): Record<string, number> {
  const c = last.counts;
  return {
    unread: c?.unread ?? 0,
    todo: last.rows.filter((r) => isDue(r)).length,
    badged: (c?.badges ?? []).reduce((n, b) => n + b.unread, 0),
    trouble: last.accs.filter((a) => !healthy(a)).length,
  };
}

export function strip(c: Counts | undefined, rows: Conversation[], s: BarSettings): Pick<BarItem, "segments" | "tooltip" | "background"> {
  if (!c) return {};
  const look = s.look ?? "mono", capsule = look === "capsule", inked = look === "mono" || capsule;
  const due = rows.filter((r) => isDue(r)).length;
  const segments: NonNullable<BarItem["segments"]> = [];
  // A badged person's unread is theirs alone: under their network's logo with the badge on it, and out of that network's count.
  const badges = (c.badges ?? []).filter((b) => b.unread > 0).slice(0, 8 - segments.length - (due ? 1 : 0));
  const taken = new Map<number, number>();
  for (const b of badges) for (const a of b.accounts) taken.set(a.id, (taken.get(a.id) ?? 0) + a.unread);
  segments.push(...badges.map((b) => {
    const nets = [...new Set(b.accounts.map((a) => accountOf(c, a.id)?.channel).filter((x): x is string => !!x))];
    const one = nets.length === 1 ? nets[0] : undefined;
    return { id: `badge:${b.key}`, icon: (one && look !== "glyphs" && logoWithBadge(one, b.badge, inked, inked)) || badgeMark(b.badge, inked), text: String(b.unread), tooltip: `${one ? `${net(one).name}: ` : ""}${b.unread} unread from ${b.name}` };
  }));
  const rest: Counts = { ...c, unread: Math.max(0, c.unread - c.accounts.filter((a) => a.counted).reduce((n, a) => n + (taken.get(a.id) ?? 0), 0)), accounts: c.accounts.map((a) => ({ ...a, unread: Math.max(0, a.unread - (taken.get(a.id) ?? 0)) })) };
  const gs = groups(rest, s.split ?? "network", !!s.uncounted).filter((g) => g.unread > 0);
  segments.push(...gs.slice(0, 8 - segments.length - (due ? 1 : 0)).map((g) => ({
    id: g.id, icon: s.split === "total" ? undefined : (look !== "glyphs" && g.channel ? logo(g.channel, inked, inked) : undefined) ?? g.glyph, text: String(g.unread), ...(!inked && s.split !== "total" && { color: g.color }), tooltip: `${g.title}: ${g.unread} unread`,
  })));
  if (due) segments.push({ id: "todo", icon: GLYPH.todo, text: String(due), ...(!inked && { color: "amber" as const }), tooltip: `${plural(due, "To do")} due` });
  const lead = rows.filter((r) => r.unread).slice(0, 3).map((r) => `${r.title}: ${truncate(lastLine(r), 60)}`);
  const words = [badges.map((b) => `${b.name} ${b.unread}`).join(", "), gs.map((g) => `${g.title} ${g.unread}`).join(", "), due ? `${plural(due, "To do")} due` : ""].filter(Boolean);
  return { segments, ...(capsule && segments.length && { background: "subtle" }), tooltip: [words.join(" · ") || "Nothing unread", ...lead].join("\n") };
}

async function renderBar(ctx?: BarCtx): Promise<BarItem> {
  hook();
  if (ctx?.settings) barConf = ctx.settings as BarSettings;
  if (ctx?.reason === "wake" || ctx?.reason === "network") live.restart();
  live.start();
  try { await fetchBar(ctx?.reason === "every" || ctx?.reason === "wake" || ctx?.reason === "update" || ctx?.reason === "cli"); } catch (e) {
    if (e instanceof NotSetUp) return { hidden: true, states: { unread: null, todo: null, badged: null, trouble: null } };
  }
  const menu = { view: renderPopover(await popState()) };
  const states = facts();
  for (const [k, v] of Object.entries(states)) state.set(k, v, EXT).catch(() => {});
  const empty = { icon: GLYPH.wisp, tooltip: last.problem ?? "Nothing unread", menu };
  if (last.problem && !last.counts) return { icon: GLYPH.wisp, stale: true, tooltip: last.problem, menu, empty, states };
  // The networks' glyphs say what the Wisp glyph would: it leads only one count, or a strip with nothing to count.
  const s = strip(last.counts, last.rows, barConf);
  const glyphs = (barConf.split ?? "network") !== "total" && !!s.segments?.length;
  return { ...(!glyphs && { icon: GLYPH.wisp }), ...s, ...(last.problem && { stale: true }), menu, empty, states };
}

/** A swipe said what it does under the finger: no HUD line over the next one. */
const quiet = ({ hud: _said, ...e }: Effect): Effect => e;
const redrawPop = async (): Promise<Effect> => ({ view: renderPopover(await popState()) });

async function popAction(action: string, ctx?: BarCtx): Promise<Effect> {
  if (ctx?.settings) barConf = ctx.settings as BarSettings;
  if (action === "pal") return { push: { extension: EXT, palette: "inbox" } };
  if (action.startsWith("at:")) { held = false; cursor = Number(action.slice(3)); return redrawPop(); }
  if (action.startsWith("tab:")) { tab = action.slice(4); cursor = undefined; allRead = false; allTabs = false; return redrawPop(); }
  if (action === "more-tabs" || action === "fewer-tabs") { allTabs = action === "more-tabs"; return redrawPop(); }
  if (action === "all-read") { allRead = true; return redrawPop(); }
  if (action.startsWith("account:")) return { open: accountUrl(Number(action.slice(8))) };
  // A click on a network's count opens the popover on its tab (a per-account count on its network's); a badge's and the To do counts on All.
  if (action.startsWith("segment:")) {
    const id = action.slice(8);
    const account = /^a\d+$/.test(id) ? last.counts?.accounts.find((a) => `a${a.id}` === id)?.channel : undefined;
    tab = account ?? (id === "todo" || id === "all" || id.startsWith("badge:") ? "all" : id);
    cursor = undefined; allRead = false;
    return redrawPop();
  }
  if (action === "wisp") return { open: webUrl() };
  if (action === "compose") return { push: { extension: EXT, palette: "new" } };
  if (action === "undo") return takeBack();
  const st = await popState();
  const byTouch = /^(go|hold|todo|read|archive):(\d+)$/.exec(action);
  if (byTouch) {
    const [, what, id] = byTouch, r = st.rows.find((x) => x.id === Number(id));
    if (!r) return redrawPop();
    if (what === "go") return pushConversation(r);
    cursor = r.id;
    held = what === "hold";
    if (held) return redrawPop();
    keepForUndo(r.id, what);
    return quiet(await writeFromPop([r.id], what, r, st));
  }
  if (action === "read-all") {
    const ids = visible(st).filter((r) => r.n).map((r) => r.id);
    undo = undefined;
    return ids.length ? writeFromPop(ids, "read", st.rows.find((r) => r.id === ids[0])!, st) : redrawPop();
  }
  const v = visible(st), cur = current(st);
  switch (action) {
    case "down": case "up": {
      held = false;
      if (!v.length) return redrawPop();
      const i = Math.max(0, v.findIndex((r) => r.id === cur?.id));
      cursor = v[(i + (action === "down" ? 1 : v.length - 1)) % v.length].id;
      return redrawPop();
    }
    case "next-tab": case "prev-tab": {
      const ids = ["all", ...st.tabs.map((t) => t.id)];
      tab = ids[(ids.indexOf(tab) + (action === "next-tab" ? 1 : ids.length - 1)) % ids.length];
      cursor = undefined; allRead = false;
      return redrawPop();
    }
    case "web": return { open: ctx?.ids?.length ? ctx.ids.map((x) => webUrl(Number(x))) : cur ? webUrl(cur.id) : webUrl() };
  }
  if (!cur) return { keep: true };
  switch (action) {
    case "open": return pushConversation(cur);
    case "preview": return { push: { extension: EXT, palette: "conversation", args: { id: cur.id, peek: true }, title: truncate(cur.title, 32) } };
    case "reply": if (held) return pushConversation(cur); replying = cur.id; draft = ""; return redrawPop();
    case "cancel": replying = undefined; draft = undefined; return redrawPop();
    case "send": {
      const text = String(ctx?.values?.input ?? "").trim();
      const to = replying;
      if (!to) return redrawPop();
      if (!text) return { ...(await redrawPop()), toast: { title: "Nothing to send", message: "Type the message first", style: "failure" } };
      try { await api.send(to, text); } catch (e) { draft = text; return { ...(await redrawPop()), toast: { title: "Could not send", message: problemOf(e), style: "failure" } }; }
      replying = undefined; draft = undefined;
      drop();
      await fetchBar(true).catch(() => {});
      return { ...(await redrawPop()), toast: { title: "Sent", message: `${cur.title}: ${truncate(text, 60)}`, style: "success" } };
    }
  }
  return writeFromPop(ctx?.ids?.length ? ctx.ids.map(Number) : [cur.id], action, cur, st);
}

// ---- links ------------------------------------------------------------------------------------------------------

async function findConversation(what: string): Promise<Conversation> {
  const s = what.trim();
  if (!s) throw new Error("conversation is required");
  if (/^\d+$/.test(s)) return one(Number(s));
  const lower = s.toLowerCase();
  for (const v of ["inbox", "all"] as const) {
    const cs = await list(v);
    const c = cs.find((x) => x.title.toLowerCase() === lower) ?? cs.find((x) => x.title.toLowerCase().includes(lower));
    if (c) return c;
  }
  throw new Error(`no conversation "${s}"`);
}

async function link(route: string, params: LinkParams): Promise<Effect | void> {
  switch (route) {
    case "open": return params.conversation ? pushConversation(await findConversation(String(params.conversation))) : { push: { extension: EXT, palette: "inbox" } };
    case "search": return { push: { extension: EXT, palette: "search", query: String(params.q ?? "") } };
    case "new": return { push: { extension: EXT, palette: "new", query: String(params.to ?? "") } };
    case "send": {
      const c = await findConversation(String(params.conversation ?? ""));
      const text = String(params.text ?? "").trim();
      if (!text) throw new Error("text is required");
      await api.send(c.id, text);
      changed();
      return { hud: `Sent to ${truncate(c.title, 40)}` };
    }
  }
}

export default {
  link,
  palettes: {
    inbox: {
      title: "Inbox",
      live: true,
      lazy: true,
      multi: true,
      placeholder: "Find a conversation by name, network or account",
      filters: VIEWS.map((v) => ({ id: v.id, title: v.title })),
      list: (_q, ctx) => guard(() => inboxRows(ctx)),
      pick: (id, action, ctx) => (id.startsWith("hint:") ? pickHint(id) : pickConversation(Number(id), action, ctx)),
      detail: async (id) => { if (id.startsWith("hint:")) return; try { return await pane(Number(id)); } catch (e) { return { markdown: `_${problemOf(e)}_` }; } },
    },
    conversations: {
      title: "Conversations",
      live: true,
      lazy: true,
      multi: true,
      placeholder: "Any conversation by name, network or account",
      list: (_q, ctx) => guard(() => conversationRows(ctx)),
      pick: (id, action, ctx) => (id.startsWith("hint:") ? pickHint(id) : pickConversation(Number(id), action, ctx)),
      detail: async (id) => { if (id.startsWith("hint:")) return; try { return await pane(Number(id)); } catch (e) { return { markdown: `_${problemOf(e)}_` }; } },
    },
    new: {
      title: "New Message",
      input: true,
      placeholder: "A person's name, a number or an address",
      list: (q, ctx) => guard(() => peopleRows(q, ctx)),
      pick: (id, action, ctx) => (id.startsWith("hint:") ? pickHint(id) : pickPerson(id, action, ctx)),
    },
    conversation: {
      title: "Conversation",
      view: (ctx) => conversationView(ctx),
      pick: (id, action) => conversationPick(id, action ?? "web"),
      onMessage: (msg, ctx) => conversationMessage(msg, ctx),
    },
    search: {
      title: "Search Wisp",
      input: true,
      multi: true,
      placeholder: "Words, from:, in:, is:unread, after:7d",
      list: (q, ctx) => guard(() => searchRows(q, ctx)),
      pick: (id, action, ctx) => (id.startsWith("hint:") ? pickHint(id) : pickHit(id, action, ctx)),
      detail: async (id) => { const h = hits.get(id); if (!h) return; try { return await pane(h.conversationId); } catch (e) { return { markdown: `_${problemOf(e)}_` }; } },
    },
    accounts: {
      title: "Wisp Accounts",
      lazy: true,
      placeholder: "An account",
      list: (_q, ctx) => guard(() => accountRows(ctx)),
      pick: (id, action) => (id.startsWith("hint:") ? pickHint(id) : { open: action === "inbox" ? `${api.base()}/inbox?account=${id}` : accountUrl(Number(id)) }),
    },
  },
  bar: {
    [ITEM]: { render: renderBar, onAction: (action, ctx) => popAction(action, ctx) },
  },
  dispose: () => { live.stop(); for (const o of opened.values()) clearTimeout(o.poll); },
} satisfies Extension;
