// A message's text as the conversation page draws it: blocks (paragraphs,
// quotes, list items, code, headings) of inline parts (links, mentions,
// code, bold, italic, strike). `chat` reads the chat apps' markup
// (WhatsApp's and Slack's `*bold*`, `_italic_`, `~strike~`), `markdown`
// GitHub's (`**bold**`, `*italic*`, `[label](url)`, `#` headings). Wisp
// keeps a labelled link as `label (url)`: the url is drawn short after its
// label. Pure, no DOM: the page and the tests both run it.

export type Part = { t: string; href?: string; b?: true; i?: true; s?: true; code?: true; mention?: "me" | "other" };
export type Block =
  | { kind: "p" | "quote" | "li" | "h"; parts: Part[] }
  | { kind: "pre"; text: string };
export type Markup = "chat" | "markdown";
export type MentionSpan = { text: string; me?: boolean };

const URL = String.raw`https?:\/\/[^\s<>"]+`;
const TRAIL = /[.,;:!?'"’”…]+$/;

/** A link without its scheme and `www.`, cut to `max`: what stands for a long url. */
export function shortUrl(href: string, max = 36): string {
  const s = href.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/** A bare url's end: trailing punctuation, and a `)` the url did not open, belong to the sentence. */
function trimUrl(u: string): string {
  let out = u.replace(TRAIL, "");
  while (out.endsWith(")") && (out.match(/\(/g)?.length ?? 0) < (out.match(/\)/g)?.length ?? 0)) out = out.slice(0, -1).replace(TRAIL, "");
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The links, mentions and code of one line, the rest left as plain runs for emphasis. */
function fixed(line: string, mentions: MentionSpan[], markup: Markup): Part[] {
  const alts = [
    String.raw`\[([^\]\n]+)\]\((${URL}?)\)`,
    String.raw` ?\((${URL}?)\)(?=$|[\s.,;:!?])`,
    `(${URL})`,
    "`([^`\\n]+)`",
    ...(mentions.length ? [`(${mentions.map((m) => escape(m.text)).sort((a, b) => b.length - a.length).join("|")})`] : []),
  ];
  const re = new RegExp(alts.join("|"), "g");
  const out: Part[] = [];
  let last = 0;
  for (const m of line.matchAll(re)) {
    let at = m.index, raw = m[0], part: Part;
    if (m[1] !== undefined) part = { t: m[1], href: m[2] };
    else if (m[3] !== undefined) part = { t: shortUrl(m[3], 32), href: m[3] };
    else if (m[4] !== undefined) {
      const u = trimUrl(m[4]);
      raw = u;
      part = { t: shortUrl(u, 48), href: u };
    } else if (m[5] !== undefined) part = { t: m[5], code: true };
    else part = { t: m[6], mention: mentions.find((x) => x.text === m[6])?.me ? "me" : "other" };
    if (raw.startsWith(" ")) { at += 1; raw = raw.slice(1); }
    out.push(...plain(line.slice(last, at), markup), part);
    last = at + raw.length;
    re.lastIndex = last;
  }
  out.push(...plain(line.slice(last), markup));
  return boldCode(out);
}

const WORD = /[\p{L}\p{N}]/u;

/** Emphasis in a plain run: each marker pair turns its text bold, italic or struck and is dropped. */
function plain(s: string, markup: Markup): Part[] {
  if (!s) return [];
  const rules: [RegExp, keyof Part][] = markup === "markdown"
    ? [[/\*\*(?=\S)([^*]+?)(?<=\S)\*\*/u, "b"], [/__(?=\S)([^_]+?)(?<=\S)__/u, "b"], [/~~(?=\S)([^~]+?)(?<=\S)~~/u, "s"], [/(?<![\p{L}\p{N}*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\p{L}\p{N}*])/u, "i"], [/(?<![\p{L}\p{N}_])_(?=\S)([^_]+?)(?<=\S)_(?![\p{L}\p{N}_])/u, "i"]]
    : [[/(?<![\p{L}\p{N}*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\p{L}\p{N}*])/u, "b"], [/(?<![\p{L}\p{N}_])_(?=\S)([^_]+?)(?<=\S)_(?![\p{L}\p{N}_])/u, "i"], [/(?<![\p{L}\p{N}~])~(?=\S)([^~]+?)(?<=\S)~(?![\p{L}\p{N}~])/u, "s"]];
  let best: { at: number; len: number; inner: string; flag: keyof Part } | undefined;
  for (const [re, flag] of rules) {
    const m = re.exec(s);
    if (m && (!best || m.index < best.at)) best = { at: m.index, len: m[0].length, inner: m[1], flag };
  }
  if (!best) return [{ t: s }];
  const inner = plain(best.inner, markup).map((p) => ({ ...p, [best!.flag]: true }));
  return [...(best.at ? [{ t: s.slice(0, best.at) }] : []), ...inner, ...plain(s.slice(best.at + best.len), markup)];
}

/** Slack's `*`code`*`: a bold marker on each side of a code span makes it bold. */
function boldCode(parts: Part[]): Part[] {
  for (let i = 1; i < parts.length - 1; i++) {
    const a = parts[i - 1], c = parts[i], z = parts[i + 1];
    if (!c.code || a.href || z.href || a.code || z.code || !a.t.endsWith("*") || !z.t.startsWith("*")) continue;
    if (a.t.length > 1 && WORD.test(a.t.at(-2)!)) continue;
    a.t = a.t.slice(0, -1); z.t = z.t.slice(1); c.b = true;
  }
  return parts.filter((p) => p.t);
}

/** The little HTML GitHub Markdown carries, as Markdown: comments and unknown tags dropped, `<code>` as backticks, `<br>` as a line break. */
function html(text: string): string {
  return text
    .replace(/<!--[^]*?-->/g, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<(code|tt)>([^<\n]*)<\/\1>/gi, "`$2`")
    .replace(/<(b|strong)>([^<\n]*)<\/\1>/gi, "**$2**")
    .replace(/<(i|em)>([^<\n]*)<\/\1>/gi, "*$2*")
    .replace(/<a\s[^>]*href="(https?:[^"]+)"[^>]*>([^<\n]*)<\/a>/gi, "[$2]($1)")
    .replace(/<\/?(details|summary|p|div|span|sub|sup|kbd|picture|source|img|table|thead|tbody|tr|td|th|ul|ol|li|h\d|blockquote|hr)\b[^>]*>/gi, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

/** Lines into blocks: code fences, `>` quotes, list items, headings (markdown), and paragraphs of the lines between. */
export function blocks(text: string, mentions: MentionSpan[] = [], markup: Markup = "chat"): Block[] {
  const out: Block[] = [];
  const src = markup === "markdown" ? html(text) : text;
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  const inline = (s: string) => fixed(s, mentions, markup);
  const flush = () => {
    if (!para.length) return;
    const parts: Part[] = [];
    para.forEach((l, i) => parts.push(...(i ? [{ t: "\n" }] : []), ...inline(l)));
    out.push({ kind: "p", parts });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const fence = /^\s*```(.*)$/.exec(l);
    if (fence) {
      flush();
      const rest = fence[1], body: string[] = [];
      const closeSame = /^(.*?)```\s*$/.exec(rest);
      if (closeSame) { out.push({ kind: "pre", text: closeSame[1] }); continue; }
      if (markup === "chat" && rest.trim()) body.push(rest);
      let j = i + 1;
      for (; j < lines.length; j++) {
        const end = /^(.*?)```\s*$/.exec(lines[j]);
        if (end) { if (end[1]) body.push(end[1]); break; }
        body.push(lines[j]);
      }
      out.push({ kind: "pre", text: body.join("\n") });
      i = j;
      continue;
    }
    if (!l.trim()) { flush(); continue; }
    const quote = /^\s*(?:>|&gt;)\s?(.*)$/.exec(l);
    if (quote) { flush(); out.push({ kind: "quote", parts: inline(quote[1]) }); continue; }
    const li = /^\s*(?:[•◦▪‣]|[-*+](?=\s)|\d{1,3}[.)](?=\s))\s*(.*)$/.exec(l);
    if (li && (markup === "markdown" || /^\s*[•◦▪‣-]/.test(l) || /^\s*\d/.test(l))) { flush(); out.push({ kind: "li", parts: inline(li[1]) }); continue; }
    const h = markup === "markdown" ? /^#{1,6}\s+(.*)$/.exec(l) : null;
    if (h) { flush(); out.push({ kind: "h", parts: inline(h[1]) }); continue; }
    para.push(l);
  }
  flush();
  return out;
}

const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\p{Emoji_Modifier}|‍|️|\s)+$/u;
/** A message of one to three emoji and nothing else, drawn large as the chat apps do. */
export function emojiOnly(text: string): boolean {
  const t = text.trim();
  if (!t || !EMOJI.test(t) || /^[\d#*\s]+$/.test(t)) return false;
  return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(t)].filter((g) => g.segment.trim()).length <= 3;
}

/** A mail's own text without what it quotes: the part before `On … wrote:` or a run of `>` lines, and whether anything was cut. */
export function unquoted(text: string): { text: string; cut: boolean } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    const wrote = /^(On\s.+|.+\s(wrote|yazdı|schrieb|a écrit)):?$/i.test(l) && /(wrote|yazdı|schrieb|a écrit):?$/i.test(l);
    const header = /^-{2,}\s*(Original Message|Forwarded message)/i.test(l) || /^From:\s.+/.test(l) && i > 0 && /^(Sent|Date):/.test(lines[i + 1]?.trim() ?? "");
    const quoted = l.startsWith(">") && lines.slice(i).every((x) => !x.trim() || x.trim().startsWith(">"));
    if ((wrote || header || quoted) && i > 0) {
      const kept = lines.slice(0, i).join("\n").trimEnd();
      if (kept) return { text: kept, cut: true };
    }
  }
  return { text: text.trimEnd(), cut: false };
}
