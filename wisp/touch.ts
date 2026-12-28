// The bar popover as a finger uses it (`View.touch`): the same blocks as
// view.ts in rows a thumb hits. A tap opens the conversation, a swipe right
// makes it a To do, a swipe left marks it read, or done when it is read, and
// a long press lists everything else. The networks are a strip of chips that
// scrolls; what a swipe did can be taken back from the buttons at the bottom.
import { column, row, text, type Action, type ViewNode, type ViewTouch } from "@zcag/pal";
import { GLYPH } from "./data.ts";
import { blocks, monogram, type PopRow, type PopState, type Tab } from "./view.ts";

const FACE = 44, SMALL_FACE = 36, LOGO = 14, BADGE = 13;

const face = (r: PopRow, size: number): ViewNode => r.avatar
  ? { type: "image", key: "av", src: r.avatar, width: size, height: size, mask: "circle", alt: r.title }
  : { type: "image", key: "av", src: monogram(r.title), width: size, height: size, mask: "circle", alt: r.title };

const mark = (key: string, t: Pick<Tab, "logo" | "glyph" | "color" | "title">, size = LOGO): ViewNode => (t.logo
  ? { type: "image", key, src: t.logo, width: size, height: size, alt: t.title }
  : text(t.glyph, { key, style: "glyph", size: size > LOGO ? "md" : "sm", color: t.color }));

const isTodo = (r: PopRow) => !!r.todo || !!r.kept;

function rowNode(r: PopRow, st: PopState): ViewNode {
  const unread = r.n > 0, loud = unread || !!r.todo;
  const tab = st.tabs.find((t) => t.id === r.channel) ?? { glyph: r.glyph, color: r.color, title: r.channel };
  const title = text(r.title, { key: "name", size: "lg", weight: unread ? "semibold" : "medium", color: loud ? undefined : "muted", lines: 1 });
  const badge: ViewNode[] = r.badge ? [{ type: "image", key: "badge", src: r.badge, width: BADGE, height: BADGE, alt: "Badge" }] : [];
  const tags: ViewNode[] = [
    ...(r.kept ? [text(GLYPH.todo, { key: "todo", style: "glyph", size: "md", color: "amber" })] : r.todo ? [{ type: "badge", key: "todo", text: r.todo, color: "amber" } as ViewNode] : []),
    ...(unread ? [{ type: "badge", key: "n", text: String(r.n), color: "blue" } as ViewNode] : []),
  ];
  return row([
    face(r, loud ? FACE : SMALL_FACE),
    column([
      row([title, ...badge, mark("net", tab), text(r.time, { key: "time", size: "sm", weight: unread ? "medium" : "regular", color: unread ? "blue" : "faint" })], { key: "top", gap: 2 }),
      row([text(r.line || " ", { key: "line", size: "md", color: unread ? undefined : "muted", lines: unread ? 2 : 1 }), ...tags], { key: "say", gap: 2 }),
    ], { key: "t", gap: 1, flex: 1 }),
  ], {
    key: `r${r.id}`, gap: 3, padding: 2, minHeight: loud ? 68 : 56, radius: true, action: `go:${r.id}`, hold: `hold:${r.id}`,
    swipe: {
      right: { action: `todo:${r.id}`, title: isTodo(r) ? "Clear To do" : "To do", glyph: GLYPH.todo, color: "amber" },
      left: unread ? { action: `read:${r.id}`, title: "Read", glyph: GLYPH.read, color: "blue" } : { action: `archive:${r.id}`, title: "Done", glyph: GLYPH.archive, color: "green" },
    },
    transition: { enter: "fade", exit: "fade" },
  });
}

function chipsNode(st: PopState): ViewNode[] {
  if (st.tabs.length < 2) return [];
  const chip = (id: string, label: ViewNode[], n: number): ViewNode => {
    const on = st.tab === id;
    return row([...label, ...(n ? [text(String(n), { key: "n", size: "md", weight: on ? "semibold" : "regular", color: on ? undefined : "muted" })] : [])], { key: `tab-${id}`, gap: 2, padding: 3, minHeight: 40, radius: true, surface: "sunken", selected: on || undefined, action: `tab:${id}` });
  };
  const order = [...st.tabs.filter((t) => t.n), ...st.tabs.filter((t) => !t.n)];
  return [row([
    chip("all", [text("All", { key: "all", size: "md", weight: "semibold", color: st.tab === "all" ? undefined : "muted" })], st.tabs.reduce((n, t) => n + t.n, 0)),
    ...order.map((t) => chip(t.id, [mark("logo", t, 18), ...(st.tab === t.id ? [text(t.title, { key: "name", size: "md", weight: "medium" })] : [])], t.n)),
  ], { key: "tabs", gap: 2, minHeight: 44, scroll: true })];
}

const troubles = (st: PopState): ViewNode[] => st.trouble.map((t) => row([
  text(GLYPH.alert, { key: "g", style: "glyph", size: "lg", color: "amber" }),
  text(`${t.label}: ${t.detail || t.state}`, { key: "t", size: "md", color: "muted", lines: 2 }),
], { key: `trouble-${t.id}`, gap: 2, padding: 2, minHeight: 44, radius: true, action: `account:${t.id}` }));

const calm = (tile: ViewNode, title: string, line: string, more: ViewNode[] = []): ViewNode => column([
  { type: "spacer", key: "above", size: 16 }, tile,
  text(title, { key: "zero-t", style: "title" }),
  text(line, { key: "zero-l", size: "md", color: "muted", align: "center" }),
  ...more,
  { type: "spacer", key: "below", size: 16 },
], { key: "touch", padding: 4, gap: 2, align: "center" });

const unreadIn = (st: PopState) => blocks(st).find((b) => b.name === "Unread")?.rows ?? [];

export function touchView(st: PopState): ViewTouch {
  const shown = blocks(st), rows = shown.flatMap((b) => b.rows), unread = unreadIn(st);
  const actions: Action[] = [
    ...rows.flatMap((r): Action[] => [
      { id: `go:${r.id}`, title: `Open ${r.title}` },
      { id: `hold:${r.id}`, title: r.title },
      { id: `todo:${r.id}`, title: isTodo(r) ? "Clear the To do" : "To do" },
      r.n ? { id: `read:${r.id}`, title: "Mark read" } : { id: `archive:${r.id}`, title: "Done" },
    ]),
    { id: "wisp", title: "Open Wisp" },
    { id: "compose", title: "New message" },
    ...(unread.length > 1 ? [{ id: "read-all", title: "Mark all read", confirm: `Mark ${unread.length} conversations read?` }] : []),
    ...(st.undo ? [{ id: "undo", title: "Undo" }] : []),
  ];
  const bar = [{ action: "compose", glyph: GLYPH.compose }, st.undo ? { action: "undo", glyph: "\u{f054c}" } : { action: "wisp", glyph: GLYPH.web }];
  if (!st.rows.length) {
    const tree = st.problem
      ? calm({ type: "tile", key: "zero", width: 56, height: 56, text: "!", color: "amber", fill: "soft" }, "Wisp is out of reach", st.problem)
      : calm({ type: "tile", key: "zero", width: 56, height: 56, text: "✓", color: "teal", fill: "soft" }, "Inbox zero", st.later ? `Nothing waiting; ${st.later} To do${st.later === 1 ? "" : "s"} for later` : "Nothing unread and nothing to do", troubles(st));
    return { tree, actions, bar };
  }
  const tree = column([
    ...chipsNode(st),
    ...shown.map((b) => column([
      row([
        text(b.name, { key: "h", size: "md", weight: "semibold", color: "muted" }), text(String(b.total), { key: "c", size: "md", color: "faint" }), { type: "spacer", key: "gap" },
        ...(b.name === "Unread" && unread.length > 1 ? [row([text("Read all", { key: "t", size: "md", weight: "medium", color: "accent" })], { key: "all", padding: 2, minHeight: 40, radius: true, action: "read-all" })] : []),
      ], { key: `h-${b.name}`, gap: 2, padding: 2, minHeight: 40 }),
      ...b.rows.map((r) => rowNode(r, st)),
      ...(b.more ? [row([text(b.more === "pal" ? `${b.total - b.rows.length} more in the inbox` : `Show ${b.total - b.rows.length} more`, { key: "t", size: "md", weight: "medium", color: "accent" })], { key: "more", minHeight: 48, justify: "center", radius: true, action: b.more })] : []),
    ], { key: `s-${b.name}`, gap: 0 })),
    ...(shown.length ? [] : [row([text("Nothing here", { key: "t", size: "md", color: "muted" })], { key: "none", minHeight: 96, justify: "center" })]),
    ...troubles(st),
  ], { key: "touch", padding: 3, gap: 2 });
  return { tree, actions, bar };
}
