// Jellyfin: Continue Watching, Next Up and Latest with posters, the
// libraries to browse (a library, a series with its seasons), a title
// search with a detail pane, Now Playing (the sessions), and the actions
// on an item: play or resume on a device (cast.ts), open in the web UI,
// mark played or unplayed, favourite. One API key (server-wide) plus the
// user whose watched state the rows show (`jellyfin_user`, else the first).
import { ago, hint, tinted, toast, truncate, type Action, type Ctx, type Detail, type Effect, type Item } from "@zcag/pal";
import { api, cached, conf, configured, GLYPH, jellyfinUser, pct, runtime } from "./http.ts";
import { dateOf, guard, pickHint, setupRow } from "./rows.ts";

export type JfItem = {
  Id: string; Name: string; Type: string; ServerId?: string; SeriesName?: string; SeriesId?: string; SeasonName?: string; IndexNumber?: number; ParentIndexNumber?: number;
  ProductionYear?: number; Overview?: string; RunTimeTicks?: number; CommunityRating?: number; OfficialRating?: string; Genres?: string[]; Album?: string; AlbumArtist?: string; Artists?: string[];
  CollectionType?: string; ImageTags?: { Primary?: string; Thumb?: string; Logo?: string }; ParentThumbItemId?: string; BackdropImageTags?: string[]; ParentBackdropItemId?: string; ParentLogoItemId?: string;
  Chapters?: { StartPositionTicks: number; Name?: string }[]; MediaStreams?: JfStream[]; AlbumId?: string; PremiereDate?: string; DateCreated?: string; Status?: string; ChildCount?: number;
  UserData?: { Played?: boolean; PlaybackPositionTicks?: number; PlayCount?: number; IsFavorite?: boolean; UnplayedItemCount?: number; LastPlayedDate?: string };
};
export type JfStream = { Type: string; Index: number; DisplayTitle?: string; Language?: string; IsDefault?: boolean; IsForced?: boolean };
export type JfSession = { Id: string; UserName?: string; DeviceName?: string; Client?: string; RemoteEndPoint?: string; LastActivityDate?: string; SupportsRemoteControl?: boolean; SupportsMediaControl?: boolean; SupportedCommands?: string[]; NowPlayingItem?: JfItem; PlayState?: { PositionTicks?: number; IsPaused?: boolean; PlayMethod?: string; AudioStreamIndex?: number; SubtitleStreamIndex?: number } };
/** A stretch of an item Jellyfin knows the kind of (Intro Skipper and the like fill them in): an intro, a recap, the credits. */
export type JfSegment = { Type: "Intro" | "Outro" | "Recap" | "Preview" | "Commercial" | "Unknown"; StartTicks: number; EndTicks: number };
type JfUser = { Id: string; Name: string; Policy?: { IsAdministrator?: boolean } };

const FIELDS = "Overview,Genres,DateCreated,ProductionYear";
const POSTER_H = 60;
const LIBRARY_ALL = 300, LIBRARY_NEWEST = 100;

export const webUrl = (id: string) => `${conf("jellyfin").url}/web/#/details?id=${id}`;
export const jfHome = () => `${conf("jellyfin").url}/web/`;

/** The user the rows are about: the setting by name, else the first administrator, else the first user. */
export async function userId(): Promise<string> {
  return cached("jellyfin:user", 3600_000, false, async () => {
    const users = await api<JfUser[]>("jellyfin", "/Users");
    const want = jellyfinUser().toLowerCase();
    const u = (want && users.find((x) => x.Name.toLowerCase() === want)) || users.find((x) => x.Policy?.IsAdministrator) || users[0];
    if (!u) throw new Error("Jellyfin has no users");
    return u.Id;
  });
}

export const info = () => api<{ ServerName: string; Version: string; Id: string }>("jellyfin", "/System/Info/Public", { timeout: 3500 });
/** When the sessions were last read: a playing session's position has moved on by the time since. */
export let sessionsAt = 0;
export const sessions = (refresh = false) => cached("jellyfin:sessions", 10_000, refresh, async () => { const list = await api<JfSession[]>("jellyfin", "/Sessions", { query: { activeWithinSeconds: 960 } }); sessionsAt = Date.now(); return list; });
export const playing = async (refresh = false) => (await sessions(refresh)).filter((s) => s.NowPlayingItem);
export const resume = async (refresh = false) => cached("jellyfin:resume", 60_000, refresh, async () => (await api<{ Items: JfItem[] }>("jellyfin", "/UserItems/Resume", { query: { userId: await userId(), limit: 20, mediaTypes: "Video", fields: FIELDS } })).Items);
export const latest = async (refresh = false) => cached("jellyfin:latest", 60_000, refresh, async () => api<JfItem[]>("jellyfin", "/Items/Latest", { query: { userId: await userId(), limit: 24, includeItemTypes: "Movie,Series,Episode", fields: FIELDS } }));
export const search = async (q: string) => (await api<{ Items: JfItem[] }>("jellyfin", "/Items", { query: { userId: await userId(), searchTerm: q, recursive: true, includeItemTypes: "Movie,Series,Episode,MusicAlbum,Audio", limit: 30, fields: FIELDS } })).Items;
export const nextUp = async (refresh = false) => cached("jellyfin:nextup", 60_000, refresh, async () => (await api<{ Items: JfItem[] }>("jellyfin", "/Shows/NextUp", { query: { userId: await userId(), limit: 20, enableResumable: "false", fields: FIELDS } })).Items);
export const views = async (refresh = false) => cached("jellyfin:views", 300_000, refresh, async () => (await api<{ Items: JfItem[] }>("jellyfin", "/UserViews", { query: { userId: await userId() } })).Items);
/** A library's titles: those matching `q`, else all of a small library by name, else a large one's newest. */
export async function libraryItems(lib: string, q: string): Promise<{ items: JfItem[]; total: number; newest: boolean }> {
  const query = { userId: await userId(), parentId: lib, recursive: true, includeItemTypes: "Movie,Series,MusicAlbum,Video", fields: FIELDS };
  if (q) { const r = await api<{ Items: JfItem[]; TotalRecordCount: number }>("jellyfin", "/Items", { query: { ...query, searchTerm: q, limit: LIBRARY_ALL } }); return { items: r.Items, total: r.TotalRecordCount, newest: false }; }
  return cached(`jellyfin:lib:${lib}`, 60_000, false, async () => {
    const all = await api<{ Items: JfItem[]; TotalRecordCount: number }>("jellyfin", "/Items", { query: { ...query, sortBy: "SortName", limit: LIBRARY_ALL } });
    if (all.TotalRecordCount <= LIBRARY_ALL) return { items: all.Items, total: all.TotalRecordCount, newest: false };
    const newest = await api<{ Items: JfItem[] }>("jellyfin", "/Items", { query: { ...query, sortBy: "DateCreated", sortOrder: "Descending", limit: LIBRARY_NEWEST } });
    return { items: newest.Items, total: all.TotalRecordCount, newest: true };
  });
}
export const episodes = async (series: string, refresh = false) => cached(`jellyfin:eps:${series}`, 60_000, refresh, async () => (await api<{ Items: JfItem[] }>("jellyfin", `/Shows/${series}/Episodes`, { query: { userId: await userId(), fields: FIELDS } })).Items);
/** The item's segments, none when the server has no segment provider. */
export const segments = (id: string) => cached(`jellyfin:segments:${id}`, 600_000, false, async () => (await api<{ Items: JfSegment[] }>("jellyfin", `/MediaSegments/${id}`)).Items).catch(() => [] as JfSegment[]);
export const seriesNextUp = async (series: string) => (await api<{ Items: JfItem[] }>("jellyfin", "/Shows/NextUp", { query: { userId: await userId(), seriesId: series, limit: 1, fields: FIELDS } })).Items[0];
const item = async (id: string) => api<JfItem>("jellyfin", `/Items/${id}`, { query: { userId: await userId(), fields: FIELDS } });
/** The item as the server has it now (the position another device just saved), kept for the rows. */
export const fresh = async (id: string) => remember(await item(id));

export const setPlayed = async (id: string, played: boolean) => { await api("jellyfin", `/UserPlayedItems/${id}`, { method: played ? "POST" : "DELETE", query: { userId: await userId() } }); };
export const setFavorite = async (id: string, fav: boolean) => { await api("jellyfin", `/UserFavoriteItems/${id}`, { method: fav ? "POST" : "DELETE", query: { userId: await userId() } }); };
/** Plays the item on the session, from `startTicks` when given. */
export const playOn = (session: string, itemId: string, startTicks?: number) => api("jellyfin", `/Sessions/${session}/Playing`, { method: "POST", query: { playCommand: "PlayNow", itemIds: itemId, ...(startTicks && { startPositionTicks: String(Math.round(startTicks)) }) }, text: true });
/** Shows the item's page on the session, for a client that does not take PlayNow. */
export const display = (session: string, it: JfItem) => api("jellyfin", `/Sessions/${session}/Viewing`, { method: "POST", query: { itemType: it.Type, itemId: it.Id, itemName: it.Name }, text: true });
export const control = (session: string, command: "PlayPause" | "Pause" | "Unpause" | "Stop" | "NextTrack" | "PreviousTrack") => api("jellyfin", `/Sessions/${session}/Playing/${command}`, { method: "POST", text: true });
/** A general command to the session's client (`SetAudioStreamIndex`, `SetSubtitleStreamIndex`), when it lists it in `SupportedCommands`. */
export const command = (session: string, name: string, args: Record<string, string>) => api("jellyfin", `/Sessions/${session}/Command`, { body: { Name: name, Arguments: args }, text: true });
/** Seeks a session to `seconds` (Jellyfin counts in 100 ns ticks). */
export const seekTo = (session: string, seconds: number) => api("jellyfin", `/Sessions/${session}/Playing/Seek`, { method: "POST", query: { seekPositionTicks: String(Math.round(seconds * 1e7)) }, text: true });

/** The poster: an episode's series' (its own primary picture is a still), else the item's own primary image, else nothing. Jellyfin serves images without a key. */
export function poster(it: JfItem, h = POSTER_H): string | undefined {
  const base = conf("jellyfin").url;
  if (it.Type === "Episode" && it.SeriesId) return `${base}/Items/${it.SeriesId}/Images/Primary?fillHeight=${h}&fillWidth=${Math.round(h * 2 / 3)}&quality=85`;
  if (it.ImageTags?.Primary) return `${base}/Items/${it.Id}/Images/Primary?fillHeight=${h}&fillWidth=${Math.round(h * 2 / 3)}&quality=85&tag=${it.ImageTags.Primary}`;
  if (it.SeriesId) return `${base}/Items/${it.SeriesId}/Images/Primary?fillHeight=${h}&fillWidth=${Math.round(h * 2 / 3)}&quality=85`;
  if (it.AlbumId) return `${base}/Items/${it.AlbumId}/Images/Primary?fillHeight=${h}&fillWidth=${h}&quality=85`;
}

/** `S1E4` for an episode. */
const epCode = (it: JfItem) => it.ParentIndexNumber !== undefined && it.IndexNumber !== undefined ? `S${it.ParentIndexNumber}E${it.IndexNumber}` : "";
/** How far into it the user is, 0..1. */
export const progress = (it: JfItem) => it.RunTimeTicks && it.UserData?.PlaybackPositionTicks ? it.UserData.PlaybackPositionTicks / it.RunTimeTicks : 0;

/** The row's name: an episode leads with its series and code, the rest with the title. */
export const nameOf = (it: JfItem) => (it.Type === "Episode" ? `${[it.SeriesName, epCode(it)].filter(Boolean).join(" ")} · ${it.Name}` : it.Name);
/** The subtitle: what kind, the year, the runtime. */
function describe(it: JfItem): string {
  const parts: string[] = [];
  if (it.Type === "Episode") parts.push("Episode");
  else if (it.Type === "Audio") parts.push([it.AlbumArtist ?? it.Artists?.[0], it.Album].filter(Boolean).join(" · "));
  else if (it.Type === "MusicAlbum") parts.push(it.AlbumArtist ?? it.Artists?.[0] ?? "Album");
  else parts.push(it.Type === "Series" ? "Series" : "Movie");
  if (it.ProductionYear && it.Type !== "Episode") parts.push(String(it.ProductionYear));
  const rt = runtime(it.RunTimeTicks);
  if (rt && it.Type !== "Series") parts.push(rt);
  return parts.join(" · ");
}

const table = new Map<string, JfItem>();
const remember = (it: JfItem) => { table.set(it.Id, it); return it; };
const find = async (id: string) => table.get(id) ?? remember(await item(id));

// All but Play and Episodes also take marked items (`multi`): each opened, the links one per line, and played or favourite set on them all to what the addressed item flips to (a season marked watched at once).
const TAIL: Action[] = [
  { id: "played", title: "Mark played / unplayed", shortcut: "cmd+shift+p", multi: true },
  { id: "favourite", title: "Favourite / unfavourite", shortcut: "cmd+f", multi: true },
  { id: "copy", title: "Copy link", shortcut: "cmd+c", multi: true },
];
const OPEN: Action = { id: "open", title: "Open in Jellyfin", shortcut: "cmd+o", multi: true };
/** A series opens its episodes and plays what is next; the rest play (resume when started) on a device. */
const actionsOf = (it: JfItem): Action[] => it.Type === "Series"
  ? [{ id: "episodes", title: "Episodes" }, { id: "play", title: "Play next up on a device", shortcut: "cmd+enter" }, OPEN, ...TAIL]
  : [{ id: "play", title: progress(it) > 0.01 && !it.UserData?.Played ? "Resume on a device" : "Play on a device" }, OPEN, ...TAIL];

export function itemRow(it: JfItem, section?: string, name = nameOf(it)): Item {
  remember(it);
  const p = progress(it), ud = it.UserData;
  const played = ud?.Played, fav = ud?.IsFavorite;
  const image = poster(it);
  return {
    id: `item:${it.Id}`,
    name,
    subtitle: describe(it),
    icon: image ? { image } : it.Type === "Audio" || it.Type === "MusicAlbum" ? GLYPH.song : GLYPH.jellyfin,
    keywords: [it.SeriesName ?? "", it.Type, ...(it.Genres ?? []), it.AlbumArtist ?? ""].filter(Boolean),
    ...(section && { section }),
    accessories: [
      ...(p > 0.01 && !played ? [{ text: pct(p) }] : []),
      ...(it.Type === "Series" && ud?.UnplayedItemCount ? [{ text: `${ud.UnplayedItemCount} unplayed` }] : []),
      ...(fav ? [{ tag: "favourite", color: "pink" }] : []),
      ...(played ? [{ tag: "played", color: "green" }] : []),
      ...(it.CommunityRating ? [{ text: `★ ${it.CommunityRating.toFixed(1)}` }] : []),
    ],
    actions: actionsOf(it),
  };
}

/** An item's pane: what it is (an episode's series and code) over its name, played and favourite as chips, the rating, the runtime and how far in large; the poster and the overview, then what the header does not say. */
export function itemDetail(it: JfItem): Detail {
  const p = progress(it), ud = it.UserData;
  const image = poster(it, 240);
  const md = [image ? `![poster](${image})` : "", it.Overview ?? "_No overview._"].filter(Boolean).join("\n\n");
  return {
    caption: it.Type === "Episode" ? [it.SeriesName, epCode(it)].filter(Boolean).join(" ") || "Episode" : [it.Type, it.ProductionYear].filter(Boolean).join(" · "),
    title: it.Name,
    chips: [...(ud?.Played ? [{ text: "played", color: "green" as const }] : []), ...(ud?.IsFavorite ? [{ text: "favourite", color: "pink" as const }] : [])],
    stats: [
      ...(it.CommunityRating ? [{ value: `★ ${it.CommunityRating.toFixed(1)}`, label: "rating" }] : []),
      ...(it.RunTimeTicks && it.Type !== "Series" ? [{ value: runtime(it.RunTimeTicks), label: "runtime" }] : []),
      ...(p > 0.01 && !ud?.Played ? [{ value: pct(p), label: "watched" }] : []),
    ],
    markdown: md,
    metadata: [
      ...(it.OfficialRating ? [{ label: "Rated", value: it.OfficialRating }] : []),
      ...(it.Genres?.length ? [{ label: "Genres", value: it.Genres.join(", ") }] : []),
      ...(ud?.Played && ud.LastPlayedDate ? [{ label: "Last watched", value: ago(ud.LastPlayedDate) }] : []),
      ...(it.DateCreated ? [{ label: "Added", value: ago(it.DateCreated) }] : []),
      { label: "Jellyfin", link: { text: "Open", href: webUrl(it.Id) } },
    ],
  };
}

export async function detail(id: string): Promise<Detail | void> {
  if (!id.startsWith("item:")) return;
  try { return itemDetail(await find(id.slice(5))); } catch { return; }
}

/** Continue Watching, Next Up (the episode after the last one watched), then Latest; a favourite or a played item says so on the row. */
export async function homeRows(refresh: boolean): Promise<Item[]> {
  if (!configured("jellyfin")) return [];
  return guard(async () => {
    const [cont, next, late] = await Promise.all([resume(refresh), nextUp(refresh).catch(() => [] as JfItem[]), latest(refresh)]);
    const seen = new Set<string>();
    const rows: Item[] = [];
    for (const it of cont) { seen.add(it.Id); if (it.SeriesId) seen.add(`series:${it.SeriesId}`); rows.push(itemRow(it, "Continue Watching")); }
    for (const it of next) if (!seen.has(it.Id) && !seen.has(`series:${it.SeriesId}`)) { seen.add(it.Id); rows.push(itemRow(it, "Next Up")); }
    for (const it of late) if (!seen.has(it.Id)) { seen.add(it.Id); rows.push({ ...itemRow(it, "Latest"), accessories: [...(itemRow(it).accessories ?? []), ...dateOf(it.DateCreated)] }); }
    if (!rows.length) rows.push(hint("empty", "Nothing to continue and nothing new", "Jellyfin's libraries have no recent additions for this user", { icon: GLYPH.jellyfin }));
    return rows;
  });
}

export async function searchRows(q: string): Promise<Item[]> {
  if (!configured("jellyfin")) return [setupRow("jellyfin")];
  if (q.trim().length < 2) return [hint("search", "Search Jellyfin", "Movies, series, episodes, albums and songs by title", { icon: GLYPH.jellyfin })];
  return guard(async () => {
    const hits = await search(q.trim());
    const order = ["Movie", "Series", "Episode", "MusicAlbum", "Audio"];
    const rows = hits.slice().sort((a, b) => order.indexOf(a.Type) - order.indexOf(b.Type)).map((it) => itemRow(it, it.Type === "Movie" ? "Movies" : it.Type === "Series" ? "Series" : it.Type === "Episode" ? "Episodes" : "Music"));
    return rows.length ? rows : [hint("none", "Nothing found", `No item in the library matches “${q.trim()}”; Request a title asks Jellyseerr for it`, { icon: GLYPH.jellyfin, actions: [{ id: "request", title: "Request a title" }] })];
  });
}

const VIEW_GLYPH: Record<string, string> = { tvshows: GLYPH.sonarr, livetv: GLYPH.sonarr, music: GLYPH.album, playlists: GLYPH.queue };

/** Browse: the user's libraries; Enter lists one. */
export async function libraryRows(refresh: boolean): Promise<Item[]> {
  if (!configured("jellyfin")) return [setupRow("jellyfin")];
  return guard(async () => (await views(refresh)).map((v): Item => ({
    id: `lib:${v.Id}`, name: v.Name, subtitle: v.CollectionType === "tvshows" ? "Shows" : v.CollectionType === "movies" ? "Movies" : v.CollectionType === "music" ? "Music" : "Library",
    icon: tinted(VIEW_GLYPH[v.CollectionType ?? ""] ?? GLYPH.jellyfin, "violet"),
    actions: [{ id: "browse", title: "Browse" }, { id: "open", title: "Open in Jellyfin", shortcut: "cmd+o" }],
  })));
}

/** One library: what matches the query, else everything by name, else (a large one) the newest. */
export async function libraryItemRows(q: string, ctx?: Ctx): Promise<Item[]> {
  const lib = (ctx?.args as { lib?: string } | undefined)?.lib;
  if (!lib) return [];
  return guard(async () => {
    const r = await libraryItems(lib, q.trim());
    const section = q.trim() ? undefined : r.newest ? `Newest of ${r.total}, type to search them all` : undefined;
    return r.items.length ? r.items.map((it) => itemRow(it, section)) : [hint("none", "Nothing found", q.trim() ? `Nothing in this library matches “${q.trim()}”` : "This library is empty", { icon: GLYPH.jellyfin })];
  });
}

/** One row per session that plays something: user, device, the item, the position. */
export function sessionRow(s: JfSession, section?: string): Item {
  const it = s.NowPlayingItem!;
  remember(it);
  const pos = it.RunTimeTicks && s.PlayState?.PositionTicks ? s.PlayState.PositionTicks / it.RunTimeTicks : 0;
  const image = poster(it);
  return {
    id: `session:${s.Id}`,
    name: nameOf(it),
    subtitle: [s.UserName, [s.DeviceName, s.Client].filter(Boolean).join(" · ")].filter(Boolean).join(" on "),
    icon: image ? { image } : tinted(GLYPH.play, "violet"),
    keywords: [s.UserName ?? "", s.DeviceName ?? "", it.SeriesName ?? ""].filter(Boolean),
    ...(section && { section }),
    accessories: [
      ...(s.PlayState?.IsPaused ? [{ tag: "paused", color: "amber" }] : [{ tag: "playing", color: "green" }]),
      ...(s.PlayState?.PlayMethod && s.PlayState.PlayMethod !== "DirectPlay" ? [{ tag: s.PlayState.PlayMethod.toLowerCase(), color: "grey" }] : []),
      { text: pct(pos) },
    ],
    actions: [
      { id: "open", title: "Open the item in Jellyfin" },
      { id: "playpause", title: s.PlayState?.IsPaused ? "Resume" : "Pause", shortcut: "cmd+enter" },
      { id: "move", title: "Move to another device", shortcut: "cmd+m" },
      { id: "stop", title: "Stop playback", shortcut: "cmd+shift+s", style: "destructive", confirm: `Stop playback on ${s.DeviceName ?? "the device"}?` },
    ],
  };
}

export async function playingRows(refresh: boolean): Promise<Item[]> {
  if (!configured("jellyfin")) return [];
  return guard(async () => {
    const list = await playing(refresh);
    return list.length ? list.map((s) => sessionRow(s)) : [hint("idle", "Nothing playing", "No Jellyfin session is playing anything right now", { icon: GLYPH.jellyfin })];
  });
}

export async function pick(id: string, action?: string, ctx?: Ctx): Promise<Effect | void> {
  if (id.startsWith("hint:")) {
    if (id === "hint:none" && action === "request") return { push: { extension: "theater", palette: "seerr-request" } };
    return pickHint(id);
  }
  if (id.startsWith("lib:")) {
    const v = (await views()).find((x) => x.Id === id.slice(4));
    if (action === "open") return { open: `${conf("jellyfin").url}/web/#/list?parentId=${id.slice(4)}` };
    return { push: { extension: "theater", palette: "jellyfin-library", args: { lib: id.slice(4) }, title: v?.Name ?? "Library", placeholder: `Search ${v?.Name ?? "the library"}` } };
  }
  if (id.startsWith("session:")) {
    const sid = id.slice(8);
    const s = (await sessions()).find((x) => x.Id === sid);
    switch (action) {
      case "move": {
        const it = s?.NowPlayingItem;
        if (!it) return toast("Nothing plays there now", undefined, "failure");
        return playOnPicker(it, { from: sid, at: s?.PlayState?.PositionTicks ?? 0 });
      }
      case "playpause": try { await control(sid, "PlayPause"); } catch (e) { return toast("Could not pause", String((e as Error).message), "failure"); } return toast(s?.PlayState?.IsPaused ? "Resumed" : "Paused");
      case "stop": try { await control(sid, "Stop"); } catch (e) { return toast("Could not stop", String((e as Error).message), "failure"); } return toast("Stopped");
      default: return { open: s?.NowPlayingItem ? webUrl(s.NowPlayingItem.Id) : jfHome() };
    }
  }
  if (!id.startsWith("item:")) return;
  const it = await find(id.slice(5));
  // The marked items (`ctx.ids`), the addressed one first, else the one.
  const all = await Promise.all((ctx?.ids ?? [id]).filter((x) => x.startsWith("item:")).map((x) => find(x.slice(5))));
  const what = all.length > 1 ? `${all.length} items` : it.Name;
  switch (action) {
    case "copy": return { copy: all.map((x) => webUrl(x.Id)).join("\n") };
    case "episodes": return { push: { extension: "theater", palette: "jellyfin-series", args: { series: it.Id }, title: it.Name } };
    case "play": {
      if (it.Type !== "Series") return playOnPicker(it);
      const next = await seriesNextUp(it.Id).catch(() => undefined) ?? (await episodes(it.Id))[0];
      return next ? playOnPicker(remember(next)) : toast("No episode to play", it.Name, "failure");
    }
    case "played": {
      const to = !it.UserData?.Played;
      for (const x of all) {
        try { await setPlayed(x.Id, to); } catch (e) { return toast("Could not mark", String((e as Error).message), "failure"); }
        remember({ ...x, UserData: { ...x.UserData, Played: to, PlaybackPositionTicks: 0 } });
      }
      return toast(to ? "Marked played" : "Marked unplayed", what);
    }
    case "favourite": {
      const to = !it.UserData?.IsFavorite;
      for (const x of all) {
        try { await setFavorite(x.Id, to); } catch (e) { return toast("Could not favourite", String((e as Error).message), "failure"); }
        remember({ ...x, UserData: { ...x.UserData, IsFavorite: to } });
      }
      return toast(to ? "Added to favourites" : "Removed from favourites", what);
    }
    case "open": return { open: all.length > 1 ? all.map((x) => webUrl(x.Id)) : webUrl(it.Id) };
    default: return pick(id, it.Type === "Series" ? "episodes" : "play", ctx);
  }
}

/** The device picker (cast.ts) for the item: resumed where it was left, or moved from the session `from` at `at` ticks. */
export function playOnPicker(it: JfItem, move?: { from: string; at: number }): Effect {
  const verb = move ? "Move" : progress(it) > 0.01 && !it.UserData?.Played ? "Resume" : "Play";
  return { push: { extension: "theater", palette: "jellyfin-play", args: { item: it.Id, name: nameOf(it), ...move }, title: `${verb} ${truncate(nameOf(it), 30)} on`, placeholder: "A device" } };
}

/** For the Theater row: the version and how many sessions play. */
export async function health() {
  const [i, s] = await Promise.all([info(), playing().catch(() => [] as JfSession[])]);
  return { version: i.Version, note: s.length ? `${s.length} watching` : "nothing playing", url: jfHome() };
}
