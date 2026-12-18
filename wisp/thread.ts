// The conversation page's model (surface/main.ts draws it), pure over what
// Wisp gave: the network's look (`skin`), the header, and the messages
// oldest to newest with what each one shows: who wrote it and their
// picture, its text in blocks (rich.ts), the message it quotes, its
// photos, files and link cards, reactions counted per emoji, a thread's
// replies, the time and the delivery ticks. Pictures arrive as data urls,
// since the page reaches no network.
import type { Conversation, Message } from "./api.ts";
import { blocks, emojiOnly, unquoted, type Block, type Markup } from "./rich.ts";

/** Each network drawn the way its own app draws a conversation. */
export type Skin = "whatsapp" | "telegram" | "sms" | "instagram" | "x" | "slack" | "rows" | "mail";
const SKINS: Record<string, Skin> = {
  whatsapp: "whatsapp", telegram: "telegram", sms: "sms", rcs: "sms", demo: "sms", instagram: "instagram", messenger: "instagram", x: "x",
  slack: "slack", discord: "slack", gmail: "mail", imap: "mail",
};
export const skinOf = (channel: string): Skin => SKINS[channel] ?? "rows";
const MARKDOWN = new Set(["github", "agent", "rss", "fellow", "grafana", "hook"]);
export const markupOf = (channel: string): Markup => (MARKDOWN.has(channel) ? "markdown" : "chat");

export type PageReaction = { emoji: string; n: number; mine: boolean; who: string };
export type PageFile = { id: number; kind: string; name: string; size?: string; image?: string; ask?: boolean };
export type PageCard = { title?: string; text?: string; link?: string; site?: string; image?: string };
export type PageMessage = {
  id: number;
  fromMe: boolean;
  who: string;
  /** The sender's picture, or their initial on `color`. */
  avatar?: string;
  initial: string;
  color: string;
  at: string;
  /** The first of a run by one sender: it carries the name and the picture. */
  first: boolean;
  /** The last of a run: a bubble's tail, the time under a run. */
  last: boolean;
  day?: string;
  subject?: string;
  blocks: Block[];
  big?: boolean;
  /** A mail's quoted history was cut off its text. */
  cut?: boolean;
  quote?: { who: string; text: string; id?: number };
  files: PageFile[];
  cards: PageCard[];
  reactions: PageReaction[];
  thread?: number;
  transcript?: string;
  status?: "pending" | "sent" | "delivered" | "read" | "failed";
  edited: boolean;
  deleted: boolean;
  email?: { from: string; address?: string; to?: string };
  link?: string;
  forwarded?: boolean;
};
export type Page = {
  id: number;
  title: string;
  skin: Skin;
  channel: string;
  network: string;
  /** The network's brand colour, for the send button and links. */
  brand: string;
  subtitle: string;
  avatar?: string;
  initial: string;
  color: string;
  group: boolean;
  badges: { text: string; tone: "todo" | "done" | "unread" }[];
  unread: number;
  messages: PageMessage[];
  more: boolean;
  canSend: boolean;
  canUnread: boolean;
  draft?: { text: string; by?: string };
  placeholder: string;
  problem?: string;
  /** The page opened without reading it (a preview). */
  peek?: boolean;
};

export type PageInput = {
  c: Conversation;
  messages: Message[];
  account: string;
  network: { name: string; color?: string };
  canSend: boolean;
  canUnread: boolean;
  more: boolean;
  now: number;
  avatar?: string;
  /** Pictures by Wisp path (a sender's avatar) and by attachment id, link-card images by their url. */
  faces: Record<string, string>;
  photos: Record<number, string>;
  cardImages: Record<string, string>;
  draft?: { text: string; by?: string };
  problem?: string;
  peek?: boolean;
  transcribing?: number;
};

const COLORS = ["#1f7a8c", "#2a9d8f", "#e76f51", "#d1495b", "#6a4c93", "#1982c4", "#5f8f2e", "#c2571a", "#8338ec", "#3a86ff"];
export const colorOf = (key: string) => { let h = 5381; for (const ch of key) h = ((h * 33) ^ ch.codePointAt(0)!) >>> 0; return COLORS[h % COLORS.length]; };
export const initialOf = (name: string) => { const n = name.replace(/^[#@+\s]+/, "").trim(); return n ? [...n][0]!.toUpperCase() : "?"; };
const BRANDS: Record<string, string> = { whatsapp: "#25d366", telegram: "#2aabee", sms: "#1a73e8", instagram: "#a033ff", x: "#1d9bf0", slack: "#611f69", gmail: "#c5221f", imap: "#1a73e8", linkedin: "#0a66c2", github: "#8250df" };
const LABEL: Record<string, string> = { image: "Photo", video: "Video", audio: "Audio", voice: "Voice message", document: "Document", sticker: "Sticker" };
const AUDIO = new Set(["voice", "audio"]);
const RUN_MS = 5 * 60_000;
const MAX_TEXT = 6000;

const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString();
export function dayLabel(iso: string, now: number): string {
  const d = new Date(iso), n = new Date(now);
  if (d.toDateString() === n.toDateString()) return "Today";
  if (d.toDateString() === new Date(now - 86_400_000).toDateString()) return "Yesterday";
  const opts: Intl.DateTimeFormatOptions = now - d.getTime() < 6 * 86_400_000 ? { weekday: "long" } : { weekday: "short", day: "numeric", month: "short", ...(d.getFullYear() !== n.getFullYear() && { year: "numeric" }) };
  return d.toLocaleDateString(undefined, opts);
}
const bytes = (n?: number) => (!n ? undefined : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export const who = (m: Pick<Message, "fromMe" | "sender">) => (m.fromMe ? "You" : m.sender.name || "Them");
/** A message on one line, for a quote. */
export function oneLine(m: Message): string {
  const t = (m.text || m.transcript || "").replace(/\s+/g, " ").trim();
  if (t) return t.length > 140 ? t.slice(0, 139) + "…" : t;
  const a = m.attachments[0];
  return a ? (a.filename || LABEL[a.kind] || "File") : m.deleted ? "Deleted" : "";
}

type Card = { title?: string; text?: string; link?: string; service?: string; image?: string };
const cardsOf = (m: Message): Card[] => {
  const raw = (m.details as { cards?: unknown } | undefined)?.cards;
  return Array.isArray(raw) ? raw.filter((c): c is Card => !!c && typeof c === "object") : [];
};
/** The images of the link cards worth fetching for the page. */
export const cardImageUrls = (msgs: Message[]) => [...new Set(msgs.flatMap((m) => cardsOf(m).map((c) => c.image)).filter((u): u is string => !!u && /^https?:\/\//.test(u)))];

function status(m: Message): PageMessage["status"] {
  if (!m.fromMe || !m.status) return undefined;
  if (m.status === "read" || m.status === "played") return "read";
  if (m.status === "delivered") return "delivered";
  if (m.status === "failed" || m.status === "error") return "failed";
  if (m.status === "pending" || m.status === "scheduled" || m.status === "queued") return "pending";
  return "sent";
}

function reactions(m: Message): PageReaction[] {
  const by = new Map<string, PageReaction & { names: string[] }>();
  for (const r of m.reactions) {
    const e = by.get(r.emoji) ?? { emoji: r.emoji, n: 0, mine: false, who: "", names: [] };
    e.n++;
    e.mine ||= r.fromMe;
    e.names.push(r.fromMe ? "You" : r.sender.name || "Someone");
    by.set(r.emoji, e);
  }
  return [...by.values()].map(({ names, ...r }) => ({ ...r, who: names.join(", ") }));
}

export function page(i: PageInput): Page {
  const c = i.c, skin = skinOf(c.channel), markup = markupOf(c.channel), group = c.kind !== "direct";
  const byExt = new Map(i.messages.filter((m) => m.externalId).map((m) => [m.externalId!, m]));
  const msgs: PageMessage[] = i.messages.map((m, k) => {
    const prev = i.messages[k - 1], next = i.messages[k + 1];
    const run = (a?: Message, b?: Message) => !!a && !!b && a.fromMe === b.fromMe && a.sender.id === b.sender.id && Math.abs(Date.parse(b.sentAt) - Date.parse(a.sentAt)) < RUN_MS && sameDay(a.sentAt, b.sentAt) && skin !== "mail";
    const name = who(m);
    const raw = (m.text ?? "").slice(0, MAX_TEXT) + ((m.text ?? "").length > MAX_TEXT ? "…" : "");
    const own = skin === "mail" ? unquoted(raw) : { text: raw, cut: false };
    const quoted = m.replyTo ? byExt.get(m.replyTo) : undefined;
    const cards = cardsOf(m).map((x): PageCard => ({ title: x.title, text: x.text, link: x.link, site: x.service, image: x.image ? i.cardImages[x.image] : undefined }));
    const det = (m.details ?? {}) as { link?: unknown; forwarded?: unknown };
    const e = m.email;
    return {
      id: m.id, fromMe: m.fromMe, who: name, avatar: m.sender.avatar ? i.faces[m.sender.avatar] : undefined,
      initial: initialOf(name), color: colorOf(m.sender.id || name), at: m.sentAt,
      first: !run(prev, m), last: !run(m, next),
      ...(!prev || !sameDay(prev.sentAt, m.sentAt) ? { day: dayLabel(m.sentAt, i.now) } : {}),
      ...(m.subject && skin === "mail" && { subject: m.subject }),
      blocks: m.deleted ? [] : blocks(own.text, m.mentions ?? [], markup),
      ...(!m.deleted && !m.attachments.length && emojiOnly(raw) && skin !== "slack" && skin !== "rows" && skin !== "mail" && { big: true }),
      ...(own.cut && { cut: true }),
      ...(m.replyTo && { quote: quoted ? { who: who(quoted), text: oneLine(quoted), id: quoted.id } : { who: "", text: "An earlier message" } }),
      files: m.attachments.map((a): PageFile => ({
        id: a.id, kind: a.kind, name: a.filename || LABEL[a.kind] || "File", size: bytes(a.size),
        ...(i.photos[a.id] && { image: i.photos[a.id] }),
        ...(AUDIO.has(a.kind) && !m.transcript && i.transcribing !== m.id && { ask: true }),
      })),
      cards,
      reactions: reactions(m),
      ...(m.thread?.replies && { thread: m.thread.replies }),
      ...(m.transcript && { transcript: m.transcript.trim() }),
      status: status(m),
      edited: m.edited, deleted: m.deleted,
      ...(e && { email: { from: e.from?.name || e.from?.address || name, address: e.from?.name ? e.from.address : undefined, to: (e.to ?? []).map((t) => t.name || t.address).filter(Boolean).join(", ") || undefined } }),
      ...(typeof det.link === "string" && { link: det.link }),
      ...(det.forwarded ? { forwarded: true } : {}),
    };
  });
  const badges: Page["badges"] = [];
  const st = c.triage.state;
  if (st === "todo" || st === "waiting") badges.push({ text: st === "waiting" ? "Waiting on them" : "To do", tone: "todo" });
  if (st === "done") badges.push({ text: "Done", tone: "done" });
  const brand = BRANDS[c.channel] ?? (i.network.color && /^#[0-9a-f]{6}$/i.test(i.network.color) ? i.network.color : "#5b6cff");
  const placeholder = skin === "slack" ? `Message ${c.title}` : skin === "mail" ? `Reply to ${msgs.filter((m) => !m.fromMe).at(-1)?.who ?? c.title}` : skin === "whatsapp" ? "Type a message" : skin === "telegram" ? "Write a message…" : skin === "instagram" ? "Message…" : skin === "x" ? "Start a new message" : skin === "sms" ? "Text message" : `Message ${c.title}`;
  return {
    id: c.id, title: c.title, skin, channel: c.channel, network: i.network.name, brand,
    subtitle: [i.network.name, i.account !== i.network.name ? i.account : "", group && c.kind !== "thread" ? c.kind : ""].filter(Boolean).join(" · "),
    ...(i.avatar && { avatar: i.avatar }),
    initial: initialOf(c.title), color: colorOf(c.title), group, badges, unread: c.unread,
    messages: msgs, more: i.more, canSend: i.canSend, canUnread: i.canUnread,
    ...(i.draft && { draft: i.draft }),
    placeholder,
    ...(i.problem && { problem: i.problem }),
    ...(i.peek && { peek: true }),
  };
}
