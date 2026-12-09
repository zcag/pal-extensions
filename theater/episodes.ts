// One series as a page: its backdrop and logo, the seasons as tabs that
// say how much of each is left, and the season's episodes as cards (the
// still, how far in, watched, the runtime and air date, the start of the
// overview). It opens on the season and the episode that are next; the
// arrows walk the episodes and the seasons, Enter plays the episode on a
// device (the picker, cast.ts), `w` marks it watched, `shift+w` the
// season, `o` opens it in Jellyfin.
import { imageData, keyHint, row, column, text, toast, type Action, type Ctx, type Effect, type View, type ViewNode } from "@zcag/pal";
import { GLYPH, cached, forget, runtime } from "./http.ts";
import * as art from "./art.ts";
import * as jf from "./jellyfin.ts";

const STILL = { w: 144, h: 81 }, BIG = { w: 224, h: 126 }, OVERVIEW_CHARS = 150, HERO_H = 112;
/** Where each series was left: the season shown and the episode under the cursor. */
const at = new Map<string, { season?: number; cursor?: string }>();

type Season = { n: number; name: string; eps: jf.JfItem[] };
type Page = { series: jf.JfItem; seasons: Season[]; next?: jf.JfItem };

const seriesOf = (ctx?: Ctx) => (ctx?.args as { series?: string } | undefined)?.series;
const seasonOf = (it: jf.JfItem) => it.ParentIndexNumber ?? 1;

async function page(series: string, fresh = false): Promise<Page> {
  const [eps, next, info] = await Promise.all([
    cached(`jellyfin:eps:${series}`, 60_000, fresh, () => jf.episodes(series)),
    jf.seriesNextUp(series).catch(() => undefined),
    cached(`jellyfin:series:${series}`, 300_000, false, () => jf.fresh(series)).catch(() => undefined),
  ]);
  const seasons: Season[] = [];
  for (const it of eps) {
    const n = seasonOf(it);
    let s = seasons.find((x) => x.n === n);
    if (!s) seasons.push(s = { n, name: n === 0 ? "Specials" : it.SeasonName ?? `Season ${n}`, eps: [] });
    s.eps.push(it);
  }
  const stand = eps[0] && { ...eps[0], Id: series, Type: "Series", Name: eps[0].SeriesName ?? "", ImageTags: {}, BackdropImageTags: undefined };
  return { series: info ?? stand ?? { Id: series, Name: "", Type: "Series" }, seasons, next };
}

/** The season shown and the episode under the cursor: as left, else where the next episode is, else the first unwatched; `moved` once the arrows or a click put it somewhere. */
function place(series: string, p: Page): { season: Season | undefined; cursor: jf.JfItem | undefined; moved: boolean } {
  const mine = at.get(series) ?? {};
  const firstOpen = p.seasons.flatMap((s) => s.eps).find((e) => !e.UserData?.Played);
  const anchor = p.next ?? firstOpen;
  const season = p.seasons.find((s) => s.n === mine.season) ?? p.seasons.find((s) => anchor && s.n === seasonOf(anchor)) ?? p.seasons[0];
  const cursor = season?.eps.find((e) => e.Id === mine.cursor) ?? season?.eps.find((e) => e.Id === anchor?.Id) ?? season?.eps.find((e) => !e.UserData?.Played) ?? season?.eps[0];
  return { season, cursor, moved: !!cursor && cursor.Id === mine.cursor };
}

const leftIn = (s: Season) => s.eps.filter((e) => !e.UserData?.Played).length;
const aired = (d?: string) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, s.lastIndexOf(" ", n - 1) > n / 2 ? s.lastIndexOf(" ", n - 1) : n - 1)}…` : s);

const stillOf = async (it: jf.JfItem, size: { w: number; h: number }): Promise<ViewNode> => {
  const su = art.stillUrl(it, size.w * 2), pic = su ? await imageData(su) : undefined;
  return pic ? { type: "image", src: pic, width: size.w, height: size.h, mask: "rounded", alt: it.Name } : { type: "tile", width: size.w, height: size.h, text: String(it.IndexNumber ?? ""), color: "violet" };
};

/** The episode the page opens on, large: what it is to you (next, half way, not started), the still, the name, the overview. */
async function featured(it: jf.JfItem, next: boolean): Promise<ViewNode> {
  const p = jf.progress(it);
  const what = next ? "Up next" : p > 0.01 ? "Continue" : "Start here";
  return row([
    column([await stillOf(it, BIG), ...(p > 0.01 ? [{ type: "progress", value: p, width: BIG.w, color: "violet" } as ViewNode] : [])], { key: "still", gap: 1 }),
    column([
      text(`${what}  ·  S${seasonOf(it)} E${it.IndexNumber ?? "?"}`.toUpperCase(), { size: "xs", weight: "semibold", color: "violet" }),
      text(it.Name, { style: "title", size: "lg" }),
      text([p > 0.01 ? `${runtime((it.RunTimeTicks ?? 0) - (it.UserData?.PlaybackPositionTicks ?? 0))} left` : runtime(it.RunTimeTicks), aired(it.PremiereDate)].filter(Boolean).join("  ·  "), { size: "xs", color: "muted" }),
      ...(it.Overview ? [text(short(it.Overview, 2 * OVERVIEW_CHARS), { size: "sm", color: "muted" })] : []),
    ], { key: "body", gap: 1, grow: true }),
  ], { key: `featured-${it.Id}`, padding: 3, gap: 3, align: "start", radius: true, surface: "elevated", action: "play", transition: { enter: "fade", exit: "fade" } });
}

async function card(it: jf.JfItem, on: boolean, next: boolean, i: number): Promise<ViewNode> {
  const p = jf.progress(it), played = !!it.UserData?.Played;
  const mark: ViewNode = played ? text(GLYPH.check, { key: "mark", style: "glyph", size: "md", color: "green" })
    : next ? { type: "badge", key: "mark", text: "next", color: "violet" }
    : p > 0.01 ? text(`${Math.round(p * 100)}%`, { key: "mark", size: "xs", color: "violet" }) : { type: "spacer", key: "mark", size: 1 };
  return row([
    column([
      await stillOf(it, STILL),
      ...(p > 0.01 && !played ? [{ type: "progress", value: p, width: STILL.w, color: "violet" } as ViewNode] : []),
    ], { key: "still", gap: 1 }),
    column([
      row([text(String(it.IndexNumber ?? "·"), { style: "number", size: "sm", color: "muted" }), text(it.Name, { size: "md", weight: "semibold", ...(played && { color: "muted" }) })], { gap: 2, align: "start" }),
      text([runtime(it.RunTimeTicks), aired(it.PremiereDate)].filter(Boolean).join("  ·  "), { size: "xs", color: "muted" }),
      ...(it.Overview ? [text(short(it.Overview, OVERVIEW_CHARS), { size: "xs", color: "faint" })] : []),
    ], { key: "body", gap: 1, grow: true }),
    mark,
  ], { key: `ep-${it.Id}`, padding: 2, gap: 3, align: "start", radius: true, ...(on && { surface: "elevated" as const, selected: true }), action: on ? "play" : `ep:${it.Id}`, transition: { enter: "fade", delay: Math.min(i, 8) } });
}

export async function view(ctx?: Ctx): Promise<View> {
  const series = seriesOf(ctx);
  if (!series) return { title: "Episodes", tree: text("Open a series from Jellyfin", { style: "muted" }), actions: [] };
  const p = await page(series, !!ctx?.refresh);
  const { season, cursor, moved } = place(series, p);
  const w = ctx?.compact ? 536 : 736;
  const feature = !moved && cursor && !cursor.UserData?.Played ? cursor : undefined;
  const heroSrc = await art.hero(p.series, jf.poster(p.series, 300), w, HERO_H);
  const all = p.seasons.flatMap((s) => s.eps), left = all.filter((e) => !e.UserData?.Played).length;
  const meta = [p.seasons.length > 1 ? `${p.seasons.length} seasons` : "", left ? `${left} to watch` : all.length ? "all watched" : "", p.series.CommunityRating ? `★ ${p.series.CommunityRating.toFixed(1)}` : "", p.series.ProductionYear ? String(p.series.ProductionYear) : ""].filter(Boolean).join("  ·  ");
  const tabs = p.seasons.map((s): ViewNode => {
    const on = s.n === season?.n, l = leftIn(s);
    return { type: "tile", key: `season-${s.n}`, width: 96, height: 40, text: s.n === 0 ? "Specials" : `Season ${s.n}`, sub: l === 0 ? "watched" : l === s.eps.length ? `${l} episodes` : `${l} left`, color: on ? "violet" : "neutral", fill: on ? "solid" : "soft", action: `season:${s.n}` };
  });
  const cards = season ? await Promise.all(season.eps.map((e, i) => card(e, moved && e.Id === cursor?.Id, e.Id === p.next?.Id, i))) : [];
  const kids: ViewNode[] = [
    heroSrc ? { type: "image", key: "hero", src: heroSrc, width: w, height: HERO_H, mask: "rounded", alt: p.series.Name } : text(p.series.Name, { key: "hero", style: "title", size: "xl" }),
    row([...(tabs.length > 1 ? tabs : []), { type: "spacer" }, text(meta, { size: "xs", weight: "medium", color: "muted" })], { key: "seasons", gap: 2 }),
    ...(feature ? [await featured(feature, feature.Id === p.next?.Id)] : []),
    column(cards.length ? cards : [text("Jellyfin has no episodes of this series yet", { style: "muted" })], { key: `eps-${season?.n ?? "none"}`, gap: 1 }),
    row([...keyHint("enter", "play"), ...keyHint(["up", "down"], "episode"), ...(tabs.length > 1 ? keyHint(["left", "right"], "season") : []), ...keyHint("w", "watched", { action: "watched" })], { key: "hints", gap: 1, minHeight: 22 }),
  ];
  const resume = cursor && jf.progress(cursor) > 0.01 && !cursor.UserData?.Played;
  const actions: Action[] = [
    { id: "play", title: cursor ? `${resume ? "Resume" : "Play"} E${cursor.IndexNumber ?? ""} on a device` : "Play" },
    { id: "watched", title: cursor?.UserData?.Played ? "Mark unwatched" : "Mark watched", shortcut: "w" },
    { id: "season-watched", title: season && leftIn(season) === 0 ? "Mark the season unwatched" : "Mark the season watched", shortcut: "shift+w" },
    { id: "open", title: "Open in Jellyfin", shortcut: ["o", "cmd+o"] },
    { id: "down", title: "Next episode", shortcut: ["down", "j"], hidden: true },
    { id: "up", title: "Previous episode", shortcut: ["up", "k"], hidden: true },
    { id: "next-season", title: "Next season", shortcut: ["right", "]", "l"], hidden: true },
    { id: "prev-season", title: "Previous season", shortcut: ["left", "[", "h"], hidden: true },
    ...(tabs.length > 1 ? p.seasons.map((s): Action => ({ id: `season:${s.n}`, title: s.name, hidden: true })) : []),
    ...(season?.eps ?? []).filter((e) => !moved || e.Id !== cursor?.Id).map((e): Action => ({ id: `ep:${e.Id}`, title: e.Name, hidden: true })),
  ];
  return { id: series, title: "Episodes", tree: column(kids, { key: "series", padding: 3, gap: 3 }), actions, keys: "actions" };
}

export async function pick(_id: string, action?: string, ctx?: Ctx): Promise<Effect | void> {
  const series = seriesOf(ctx);
  if (!series || !action) return;
  const p = await page(series);
  const { season, cursor, moved } = place(series, p);
  const set = (o: { season?: number; cursor?: string }) => at.set(series, { ...at.get(series), ...o });
  const again = async (fresh = false, extra: Effect = {}): Promise<Effect> => ({ view: await view({ ...ctx, refresh: fresh } as Ctx), ...extra });
  const eps = season?.eps ?? [], i = eps.findIndex((e) => e.Id === cursor?.Id), si = p.seasons.findIndex((s) => s.n === season?.n);
  const toSeason = (s?: Season) => { if (s) set({ season: s.n, cursor: undefined }); };
  if (action.startsWith("ep:")) { set({ season: season?.n, cursor: action.slice(3) }); return again(); }
  if (action.startsWith("season:")) { toSeason(p.seasons.find((s) => s.n === Number(action.slice(7)))); return again(); }
  switch (action) {
    case "down": if (eps.length) set({ season: season?.n, cursor: eps[moved ? Math.min(eps.length - 1, i + 1) : Math.max(0, i)]!.Id }); return again();
    case "up": if (eps.length) set({ season: season?.n, cursor: eps[moved ? Math.max(0, i - 1) : Math.max(0, i)]!.Id }); return again();
    case "next-season": toSeason(p.seasons[si + 1]); return again();
    case "prev-season": toSeason(p.seasons[si - 1]); return again();
    case "play": return cursor ? jf.playOnPicker(cursor) : undefined;
    case "open": return cursor ? { open: jf.webUrl(cursor.Id) } : { open: jf.webUrl(series) };
    case "watched": case "season-watched": {
      const list = action === "watched" ? (cursor ? [cursor] : []) : eps;
      const to = action === "watched" ? !cursor?.UserData?.Played : leftIn(season!) > 0;
      try { for (const e of list) await jf.setPlayed(e.Id, to); } catch (e) { return toast("Could not mark", (e as Error).message, "failure"); }
      if (action === "watched" && to && eps[i + 1]) set({ season: season?.n, cursor: eps[i + 1]!.Id });
      forget(`jellyfin:eps:${series}`, "jellyfin:resume", "jellyfin:nextup");
      return again(true, { hud: `${to ? "Watched" : "Unwatched"}: ${list.length === 1 ? list[0]!.Name : `${list.length} episodes`}` });
    }
  }
}
