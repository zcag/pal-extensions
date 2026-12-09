// One Jellyfin library as a wall of posters: a page at a time (the
// pictures of that page only are fetched), the arrows walk the grid and
// turn the page at its edge, Enter opens a series' Episodes or plays a
// film on a device, typing (or `/`) opens a filter that Enter applies
// across the whole library.
import { imageData, keyHint, row, column, text, type Action, type Ctx, type Effect, type View, type ViewNode } from "@zcag/pal";
import { runtime } from "./http.ts";
import * as jf from "./jellyfin.ts";

const ROWS = 3, GAP = 8;
const TYPED = "abcdefghijklmnopqrstuvwxyz0123456789".split("");
/** Where each library was left: the title under the cursor, the filter, whether the field is open. */
const at = new Map<string, { cursor?: string; q: string; typing?: string }>();

const libOf = (ctx?: Ctx) => (ctx?.args as { lib?: string } | undefined)?.lib;
const layout = (compact?: boolean) => {
  const w = compact ? 536 : 736, cols = compact ? 4 : 6, pw = Math.floor((w - (cols - 1) * GAP) / cols);
  return { w, cols, pw, ph: Math.round(pw * 1.5), page: cols * ROWS };
};

/** What a title is to you, under its name: a film's year and length or how much is left, a series' episodes to watch. */
function about(it: jf.JfItem): { line: string; color?: "green" | "violet" } {
  const ud = it.UserData, p = jf.progress(it);
  if (it.Type === "Series") return ud?.UnplayedItemCount ? { line: `${ud.UnplayedItemCount} to watch`, color: "violet" } : ud?.Played ? { line: "watched", color: "green" } : { line: String(it.ProductionYear ?? "Series") };
  if (ud?.Played) return { line: "watched", color: "green" };
  if (p > 0.01) return { line: `${runtime((it.RunTimeTicks ?? 0) - (ud?.PlaybackPositionTicks ?? 0))} left`, color: "violet" };
  return { line: [it.ProductionYear, runtime(it.RunTimeTicks)].filter(Boolean).join(" · ") };
}

async function card(it: jf.JfItem, on: boolean, i: number, l: ReturnType<typeof layout>): Promise<ViewNode> {
  const pic = jf.poster(it, l.ph * 2), src = pic ? await imageData(pic) : undefined;
  const a = about(it), p = jf.progress(it);
  return column([
    src ? { type: "image", src, width: l.pw, height: l.ph, mask: "rounded", alt: it.Name } : { type: "tile", width: l.pw, height: l.ph, text: it.Name.slice(0, 1), color: "violet" },
    ...(p > 0.01 && !it.UserData?.Played ? [{ type: "progress", value: p, width: l.pw, color: "violet" } as ViewNode] : []),
    text(it.Name, { size: "xs", weight: "semibold", width: l.pw }),
    text(a.line, { size: "xs", color: a.color ?? "muted", width: l.pw }),
  ], { key: `t-${it.Id}`, width: l.pw, gap: 1, radius: true, ...(on && { selected: true }), action: on ? "open" : `pick:${it.Id}`, transition: { enter: "fade", delay: Math.min(i, 8) } });
}

export async function view(ctx?: Ctx): Promise<View> {
  const lib = libOf(ctx);
  if (!lib) return { title: "Library", tree: text("Open a library from Browse Jellyfin", { style: "muted" }), actions: [] };
  const st = at.get(lib) ?? { q: "" }, l = layout(ctx?.compact);
  const r = await jf.libraryItems(lib, st.q);
  const i = Math.max(0, r.items.findIndex((x) => x.Id === st.cursor)), page = Math.floor(i / l.page), pages = Math.max(1, Math.ceil(r.items.length / l.page));
  const shown = r.items.slice(page * l.page, page * l.page + l.page);
  const cards = await Promise.all(shown.map((it, k) => card(it, page * l.page + k === i, k, l)));
  const meta = st.q ? `${r.items.length} matching “${st.q}”` : r.newest ? `the newest ${r.items.length} of ${r.total}` : `${r.total} title${r.total === 1 ? "" : "s"}`;
  const cur = r.items[i];
  const tree = column([
    row([text(meta, { size: "xs", weight: "medium", color: "muted" }), { type: "spacer" }, ...(pages > 1 ? [text(`${page + 1} / ${pages}`, { style: "mono", size: "xs", color: "muted" })] : [])], { key: "meta" }),
    ...(cards.length ? Array.from({ length: Math.ceil(cards.length / l.cols) }, (_, k) => row(cards.slice(k * l.cols, k * l.cols + l.cols), { key: `row-${k}`, gap: 2, align: "start" })) : [text(st.q ? `Nothing in this library matches “${st.q}”` : "This library is empty", { key: "none", style: "muted" })]),
    row([...keyHint("enter", cur?.Type === "Series" ? "episodes" : "play"), ...keyHint("/", "filter", { action: "type" }), ...(st.q ? keyHint("backspace", "all", { action: "clear" }) : []), ...(pages > 1 ? keyHint(["[", "]"], "page") : [])], { key: "hints", gap: 1, minHeight: 22 }),
  ], { key: `lib-${page}`, padding: 3, gap: 3 });
  const actions: Action[] = [
    { id: "open", title: cur?.Type === "Series" ? "Episodes" : "Play on a device" },
    { id: "web", title: "Open in Jellyfin", shortcut: "cmd+o" },
    { id: "type", title: "Filter the library", shortcut: "/" },
    { id: "clear", title: "Every title", shortcut: "backspace", ...(st.q ? {} : { hidden: true as const }) },
    ...(st.typing !== undefined ? [{ id: "submit", title: "Filter" }, { id: "cancel", title: "Close the filter" }] : []),
    { id: "right", title: "Next title", shortcut: ["right", "l"], hidden: true }, { id: "left", title: "Previous title", shortcut: ["left", "h"], hidden: true },
    { id: "down", title: "Title below", shortcut: ["down", "j"], hidden: true }, { id: "up", title: "Title above", shortcut: ["up", "k"], hidden: true },
    { id: "next-page", title: "Next page", shortcut: ["]", "pagedown"], hidden: true }, { id: "prev-page", title: "Previous page", shortcut: ["[", "pageup"], hidden: true },
    ...TYPED.filter((c) => !"hjkl".includes(c)).map((c): Action => ({ id: `key:${c}`, title: `Filter by ${c}`, shortcut: c, hidden: true })),
    ...shown.filter((it) => it.Id !== cur?.Id).map((it): Action => ({ id: `pick:${it.Id}`, title: it.Name, hidden: true })),
  ];
  return { id: lib, title: "Library", tree, actions, keys: "actions", ...(st.typing !== undefined && { input: { value: st.typing, placeholder: "A title in this library", submit: "submit", cancel: "cancel" } }) };
}

export async function pick(_id: string, action?: string, ctx?: Ctx): Promise<Effect | void> {
  const lib = libOf(ctx);
  if (!lib || !action) return;
  const st = at.get(lib) ?? { q: "" }, l = layout(ctx?.compact);
  at.set(lib, st);
  const again = async (): Promise<Effect> => ({ view: await view(ctx) });
  const items = (await jf.libraryItems(lib, st.q)).items;
  const i = Math.max(0, items.findIndex((x) => x.Id === st.cursor));
  const go = (n: number) => { if (items.length) st.cursor = items[Math.min(items.length - 1, Math.max(0, n))]!.Id; };
  if (action.startsWith("pick:")) { st.cursor = action.slice(5); return again(); }
  if (action.startsWith("key:")) { st.typing = action.slice(4); return again(); }
  switch (action) {
    case "right": go(i + 1); return again();
    case "left": go(i - 1); return again();
    case "down": go(i + l.cols); return again();
    case "up": go(i - l.cols); return again();
    case "next-page": go((Math.floor(i / l.page) + 1) * l.page); return again();
    case "prev-page": go((Math.floor(i / l.page) - 1) * l.page); return again();
    case "type": st.typing = st.typing ?? ""; return again();
    case "cancel": st.typing = undefined; return again();
    case "submit": st.q = String(ctx?.values?.input ?? "").trim(); st.typing = undefined; st.cursor = undefined; return again();
    case "clear": st.q = ""; st.cursor = undefined; return again();
    case "open": return items[i] ? jf.pick(`item:${items[i]!.Id}`) : undefined;
    case "web": return items[i] ? { open: jf.webUrl(items[i]!.Id) } : undefined;
  }
}
