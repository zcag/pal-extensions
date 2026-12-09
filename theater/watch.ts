// The Now Playing bar item: Jellyfin from the bar. The strip says what
// plays (paused muted, the position as a fill). The popover is the remote:
// the device it plays on, the title's backdrop with its logo, the position
// with when it ends and when the credits roll, the transport (back 30 s,
// play or pause, forward 30 s, stop, a click on the bar seeks), the
// devices as cards (the one in use lit: a click moves what plays there),
// and what is next as posters. With nothing playing it is the way back
// in: the chosen title's backdrop with Resume, Continue Watching and Next
// Up as a poster shelf (a click chooses, a second plays), and the device
// it plays on. The item hides then, keeping its glyph and the same popover
// for a strip that wants it.
import { clock, imageData, keyHint, now, row, column, text, toast, POPOVER_W, type Action, type BarItem, type Effect, type View, type ViewNode } from "@zcag/pal";
import { EXTENSION, GLYPH, configured, log, runtime } from "./http.ts";
import * as art from "./art.ts";
import * as cast from "./cast.ts";
import * as jf from "./jellyfin.ts";

const SKIP_S = 30, STRIP_CHARS = 44, PLAYING_REFRESH_S = 15;
/** Credits shorter than this are not worth a time of their own next to the end. */
const CREDITS_MIN_S = 120;
const W = POPOVER_W, GAP = 8, COLS = 4, DEVICE_COLS = 3, HERO_H = 156;
const SHELF = { playing: COLS, idle: 2 * COLS };
const PW = Math.floor((W - (COLS - 1) * GAP) / COLS), PH = Math.round(PW * 1.5);
/** Jellyfin's purple, faint: the card of the device in use. */
const LIT = "#aa5cc338";

/** The session the popover leads with (another one picked by a click), the device the next title plays on, the shelf's cursor. */
let leadId: string | undefined;
let where: string | undefined;
let cursor: string | undefined;

type State = { sessions: jf.JfSession[]; lead?: jf.JfSession; targets: cast.Target[]; shelf: jf.JfItem[]; where?: string };

const leadOf = (list: jf.JfSession[]) => list.find((s) => s.Id === leadId) ?? list.find((s) => !s.PlayState?.IsPaused) ?? list[0];
const position = (s: jf.JfSession) => (s.PlayState?.PositionTicks ?? 0) / 1e7;
const hms = (sec: number) => { const t = Math.max(0, Math.round(sec)), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`; };
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const keyOfSession = (targets: cast.Target[], s?: jf.JfSession) => (s ? targets.find((t) => t.session?.Id === s.Id)?.key : undefined);
const chunks = <T>(list: T[], n: number) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

async function state(fresh: boolean): Promise<State> {
  const [sessions, targets, resume, next] = await Promise.all([jf.playing(fresh), cast.targets().catch(() => [] as cast.Target[]), jf.resume(fresh).catch(() => [] as jf.JfItem[]), jf.nextUp(fresh).catch(() => [] as jf.JfItem[])]);
  const lead = leadOf(sessions);
  const seen = new Set<string>();
  const shelf: jf.JfItem[] = [];
  for (const it of [...resume, ...next]) {
    const k = it.SeriesId ?? it.Id;
    if (seen.has(k) || it.Id === lead?.NowPlayingItem?.Id) continue;
    seen.add(k);
    shelf.push(it);
  }
  const chosen = targets.some((t) => t.key === where) ? where : keyOfSession(targets, lead) ?? targets.find((t) => t.kind === "tv" || t.name === "Apple TV")?.key ?? targets[0]?.key;
  return { sessions, lead, targets, shelf: shelf.slice(0, lead?.NowPlayingItem ? SHELF.playing : SHELF.idle), where: chosen };
}

// ---- the strip ------------------------------------------------------------------------------------------------

/** What plays, the first playing session leading; nothing playing hides with the glyph and the popover kept. */
export async function render(fresh: boolean): Promise<BarItem> {
  if (!configured("jellyfin")) return { hidden: true };
  const st = await state(fresh);
  const menu = { view: await view(st) };
  const states = { watching: st.sessions.length };
  const s = st.lead, it = s?.NowPlayingItem;
  if (!s || !it) return { hidden: true, states, empty: { icon: GLYPH.jellyfin, tooltip: st.shelf.length ? `Nothing playing; ${st.shelf.length} to continue` : "Nothing playing on Jellyfin", menu } };
  const paused = !!s.PlayState?.IsPaused;
  return {
    icon: paused ? GLYPH.pause : GLYPH.play,
    title: cut(jf.nameOf(it), STRIP_CHARS),
    ...(paused && { color: "muted" as const }),
    ...(it.RunTimeTicks && { progress: Math.min(1, (s.PlayState?.PositionTicks ?? 0) / it.RunTimeTicks) }),
    tooltip: `${jf.nameOf(it)} on ${s.DeviceName ?? s.Client ?? "a device"}${paused ? ", paused" : ""}${st.sessions.length > 1 ? ` (and ${st.sessions.length - 1} more)` : ""}`,
    states,
    menu,
    refresh: PLAYING_REFRESH_S,
  };
}

// ---- the popover ----------------------------------------------------------------------------------------------

/** Above the title: an episode's series and code, a film's year and genres. */
const eyebrow = (it: jf.JfItem) => (it.Type === "Episode"
  ? [it.SeriesName, it.ParentIndexNumber !== undefined && it.IndexNumber !== undefined ? `S${it.ParentIndexNumber} E${it.IndexNumber}` : ""]
  : [it.ProductionYear ? String(it.ProductionYear) : "", it.Genres?.slice(0, 2).join(", ")]).filter(Boolean).join("  ·  ").toUpperCase();

async function heroArt(it: jf.JfItem): Promise<ViewNode> {
  const src = await art.hero(it, jf.poster(it, 360), W, HERO_H);
  return src
    ? { type: "image", key: `hero-${it.Id}`, src, width: W, height: HERO_H, mask: "rounded", alt: it.Name, transition: { enter: "fade" } }
    : { type: "gradient", key: `hero-${it.Id}`, width: W, height: HERO_H, layers: [{ stops: ["#3b1f52", "#aa5cc3"], direction: "up" }] };
}

const titles = (it: jf.JfItem): ViewNode => column([
  ...(eyebrow(it) ? [text(eyebrow(it), { key: "eyebrow", size: "xs", weight: "medium", color: "muted", width: W })] : []),
  text(it.Name, { key: `name-${it.Id}`, style: "title", size: "lg", width: W, transition: { enter: "fade" } }),
], { key: "titles", gap: 0 });

/** Where it plays, above the art: the device's glyph lit, its name and app, playing or paused. */
function playsOn(s: jf.JfSession, st: State): ViewNode {
  const t = st.targets.find((x) => x.session?.Id === s.Id);
  const paused = !!s.PlayState?.IsPaused;
  return row([
    text(cast.KIND_GLYPH[t ? cast.kindOf(t) : "tv"], { style: "glyph", size: "md", color: "violet" }),
    text(t?.name ?? s.DeviceName ?? "A device", { size: "sm", weight: "semibold" }),
    ...(s.Client && s.Client !== t?.name ? [text(s.Client, { size: "xs", color: "muted" })] : []),
    { type: "spacer" },
    { type: "badge", key: `st-${paused}`, text: paused ? "paused" : "playing", color: paused ? "amber" : "violet" },
  ], { key: "plays-on", gap: 2 });
}

/** The position: a slider a click seeks, the time in and the time left, and the clock when the credits roll and when it ends. */
function timeline(s: jf.JfSession): ViewNode[] {
  const it = s.NowPlayingItem!, dur = (it.RunTimeTicks ?? 0) / 1e7, pos = position(s), paused = !!s.PlayState?.IsPaused;
  if (!dur) return [];
  const at = (sec: number) => clock(now() + (sec - pos) * 1000);
  const credits = it.Chapters?.find((c) => /credit/i.test(c.Name ?? "") && c.StartPositionTicks / 1e7 > pos && dur - c.StartPositionTicks / 1e7 > CREDITS_MIN_S);
  const mid = [credits ? `credits ${at(credits.StartPositionTicks / 1e7)}` : "", paused ? "" : `ends ${at(dur)}`].filter(Boolean).join("  ·  ");
  return [
    { type: "slider", key: "seek", value: Math.min(1, pos / dur), width: W, label: "Position", action: "seek", color: paused ? "grey" : "violet" },
    row([text(hms(pos), { style: "mono", size: "xs", color: "muted", width: 64 }), text(mid, { size: "xs", color: "muted", align: "center", width: W - 128 }), text(`-${hms(dur - pos)}`, { style: "mono", size: "xs", color: "muted", width: 64, align: "end" })], { key: "times", gap: 0, justify: "between" }),
  ];
}

function transport(s: jf.JfSession): ViewNode {
  const paused = !!s.PlayState?.IsPaused;
  const btn = (key: string, glyph: string, action: string, o: { w?: number; h?: number; sub?: string; main?: boolean; quiet?: boolean } = {}): ViewNode =>
    ({ type: "tile", key, width: o.w ?? 52, height: o.h ?? 44, text: glyph, ...(o.sub && { sub: o.sub }), color: o.main ? "violet" : "neutral", fill: o.main ? "solid" : o.quiet ? "outline" : "soft", action });
  return row([
    { type: "spacer", key: "balance", size: 44 },
    row([btn("back", "\u{f045f}", "back", { sub: `${SKIP_S}` }), btn("pp", paused ? GLYPH.play : GLYPH.pause, "playpause", { w: 72, h: 52, main: true }), btn("fwd", "\u{f0211}", "fwd", { sub: `${SKIP_S}` })], { key: "middle", gap: 3 }),
    btn("stop", "\u{f04db}", "stop", { w: 44, h: 36, quiet: true }),
  ], { key: "transport", justify: "between" });
}

/** What a place is doing, in a word or two. */
function doing(t: cast.Target): string {
  if (t.session?.NowPlayingItem) return t.session.PlayState?.IsPaused ? "paused" : "playing";
  if (t.kind === "browser") return "opens a tab";
  if (t.kind === "tv") return `opens ${cast.tvApp()}`;
  return "ready";
}

/** The devices as cards: the one in use (or chosen) lit; a click moves what plays there, or picks where the next title plays. */
function devices(st: State, playing: boolean): ViewNode {
  const inUse = keyOfSession(st.targets, st.lead) ?? st.where;
  const list = st.targets.slice(0, 9);
  const lines = chunks(list, DEVICE_COLS).map((line, r) => {
    const cw = Math.floor((W - (DEVICE_COLS - 1) * GAP) / DEVICE_COLS), tw = cw - 2 * 8 - 28;
    const cards = line.map((t): ViewNode => {
      const on = t.key === inUse;
      return row([
        text(cast.KIND_GLYPH[cast.kindOf(t)], { style: "glyph", size: "lg", color: on ? "violet" : "faint", width: 20 }),
        column([text(t.name, { size: "sm", weight: "semibold", width: tw }), text(on && !t.session?.NowPlayingItem && playing ? "chosen" : doing(t), { size: "xs", color: on ? "violet" : "muted", width: tw })], { gap: 0 }),
      ], { key: `dev-${t.key}`, width: cw, padding: 2, gap: 2, radius: true, surface: on ? LIT : "sunken", action: `device:${t.key}`, transition: { enter: "fade" } });
    });
    return row(cards, { key: `dev-row-${r}`, gap: 2 });
  });
  return column([text(playing ? "Watch on" : "Play on", { key: "dev-cap", size: "xs", weight: "medium", color: "muted" }), ...lines], { key: "devices", gap: 2 });
}

/** A poster on the shelf: the art, how far in, the series or title and what is next of it; a click chooses it, a second plays it. */
async function posterCard(it: jf.JfItem, focused: boolean, ringed: boolean, i: number): Promise<ViewNode> {
  const pic = jf.poster(it, PH * 2);
  const img = pic ? await imageData(pic) : undefined;
  const p = jf.progress(it);
  const left = (it.RunTimeTicks ?? 0) - (it.UserData?.PlaybackPositionTicks ?? 0);
  const sub = it.Type === "Episode" ? `S${it.ParentIndexNumber ?? "?"} E${it.IndexNumber ?? "?"}${p > 0.01 ? ` · ${runtime(left)}` : ""}` : p > 0.01 ? `${runtime(left)} left` : runtime(it.RunTimeTicks);
  return column([
    img ? { type: "image", src: img, width: PW, height: PH, mask: "rounded", alt: it.Name } : { type: "tile", width: PW, height: PH, text: (it.SeriesName ?? it.Name).slice(0, 1), color: "violet" },
    { type: "progress", value: p > 0.01 ? p : 0, width: PW, color: p > 0.01 ? "violet" : "grey" },
    text(it.SeriesName ?? it.Name, { size: "xs", weight: "semibold", width: PW }),
    text(sub, { size: "xs", color: "muted", width: PW }),
  ], { key: `up-${it.Id}`, gap: 1, width: PW, radius: true, selected: ringed || undefined, action: focused ? `play:${it.Id}` : `focus:${it.Id}`, transition: { enter: "fade", delay: Math.min(i, 8) } });
}

async function shelfOf(st: State, caption: string, focus: number, ring: number): Promise<ViewNode> {
  const cards = await Promise.all(st.shelf.map((it, i) => posterCard(it, i === focus, i === ring, i)));
  return column([text(caption, { key: "up-cap", size: "xs", weight: "medium", color: "muted" }), ...chunks(cards, COLS).map((line, r) => row(line, { key: `up-row-${r}`, gap: 2, align: "start" }))], { key: "shelf", gap: 2 });
}

/** Nothing playing: the chosen title large with Resume on the chosen device. */
async function chosen(it: jf.JfItem, st: State): Promise<ViewNode[]> {
  const p = jf.progress(it), dev = st.targets.find((t) => t.key === st.where)?.name ?? "a device";
  const left = (it.RunTimeTicks ?? 0) - (it.UserData?.PlaybackPositionTicks ?? 0);
  const resumable = p > 0.01 && !it.UserData?.Played;
  return [
    await heroArt(it),
    titles(it),
    row(resumable
      ? [{ type: "progress", value: p, width: 120, color: "violet" }, text(`${runtime(left)} left of ${runtime(it.RunTimeTicks)}`, { size: "xs", color: "muted" })]
      : [text(it.Type === "Episode" ? `Next episode · ${runtime(it.RunTimeTicks)}` : runtime(it.RunTimeTicks), { size: "xs", color: "muted" })], { key: "how-far", gap: 2 }),
    row([
      { type: "tile", key: "go", height: 40, width: resumable ? 260 : W, text: `${GLYPH.play}  ${resumable ? "Resume" : "Play"} on ${dev}`, color: "violet", fill: "solid", action: "play" },
      ...(resumable ? [{ type: "tile", key: "from-start", height: 40, width: W - 260 - GAP, text: "From the start", color: "neutral", fill: "outline", action: "start" } as ViewNode] : []),
    ], { key: "go-row", gap: 2 }),
  ];
}

async function view(st: State): Promise<View> {
  const kids: ViewNode[] = [];
  const s = st.lead, it = s?.NowPlayingItem;
  const ringed = st.shelf.findIndex((x) => x.Id === cursor);
  const focus = it ? ringed : Math.max(0, ringed);
  const picked = st.shelf[focus];
  if (s && it) {
    kids.push(playsOn(s, st), await heroArt(it), titles(it), column(timeline(s), { key: "timeline", gap: 1 }), transport(s));
    const others = st.sessions.filter((x) => x.Id !== s.Id);
    if (others.length) kids.push(column(others.map((o) => row([text(o.PlayState?.IsPaused ? GLYPH.pause : GLYPH.play, { style: "glyph", size: "sm", color: o.PlayState?.IsPaused ? "faint" : "violet" }), text(`${o.UserName ?? ""} on ${o.DeviceName ?? o.Client}: ${jf.nameOf(o.NowPlayingItem!)}`, { size: "xs", color: "muted", width: W - 40 })], { key: `o-${o.Id}`, gap: 1, action: `lead:${o.Id}` })), { key: "others", gap: 0 }));
    if (st.targets.length) kids.push(devices(st, true));
    if (st.shelf.length) kids.push(await shelfOf(st, "Up next", focus, ringed));
  } else if (picked) {
    kids.push(...(await chosen(picked, st)));
    kids.push(await shelfOf(st, "Continue watching", focus, ringed));
    if (st.targets.length) kids.push(devices(st, false));
  } else {
    kids.push(column([text(GLYPH.jellyfin, { style: "glyph", size: "xl", color: "faint" }), text("Nothing playing, nothing to continue", { size: "sm", color: "muted" })], { key: "idle", gap: 2, align: "center", padding: 4 }));
    if (st.targets.length) kids.push(devices(st, false));
  }
  kids.push(row([
    ...(s ? [...keyHint("space", s.PlayState?.IsPaused ? "resume" : "pause"), ...keyHint(["left", "right"], `${SKIP_S} s`)] : picked ? [...keyHint("enter", "play"), ...keyHint(["left", "right"], "choose")] : []),
    ...keyHint("b", "browse", { action: "browse" }), ...keyHint("/", "search", { action: "search" }),
  ], { key: "hints", gap: 1, minHeight: 22 }));
  const devName = (k?: string) => st.targets.find((t) => t.key === k)?.name ?? "a device";
  const actions: Action[] = [
    ...(st.shelf.length ? [{ id: "play", title: `Play on ${devName(keyOfSession(st.targets, s) ?? st.where)}` }, { id: "start", title: "Play from the beginning" }] : []),
    ...(s ? [
      { id: "playpause", title: s.PlayState?.IsPaused ? "Resume" : "Pause", shortcut: "space" },
      { id: "back", title: `Back ${SKIP_S} s`, shortcut: "left" },
      { id: "fwd", title: `Forward ${SKIP_S} s`, shortcut: "right" },
      { id: "stop", title: "Stop", shortcut: "x", style: "destructive" as const },
      { id: "seek", title: "Seek", hidden: true as const },
    ] : []),
    ...st.targets.slice(0, 9).map((t, i): Action => ({ id: `device:${t.key}`, title: s && keyOfSession(st.targets, s) !== t.key ? `Move to ${t.name}` : `Play on ${t.name}`, shortcut: String(i + 1) })),
    { id: "browse", title: "Browse Jellyfin", shortcut: "b" },
    { id: "search", title: "Search Jellyfin", shortcut: "/" },
    { id: "open-pal", title: "Open in pal", shortcut: "p" },
    { id: "down", title: "Next title", shortcut: s ? ["down", "j"] : ["right", "down", "l", "j"], hidden: true },
    { id: "up", title: "Previous title", shortcut: s ? ["up", "k"] : ["left", "up", "h", "k"], hidden: true },
    ...st.shelf.map((x, i): Action => (i === focus ? { id: `play:${x.Id}`, title: `Play ${jf.nameOf(x)}`, hidden: true } : { id: `focus:${x.Id}`, title: `Choose ${jf.nameOf(x)}`, hidden: true })),
    ...st.sessions.filter((x) => x.Id !== s?.Id).map((x): Action => ({ id: `lead:${x.Id}`, title: `Show ${x.DeviceName}`, hidden: true })),
  ];
  return { tree: column(kids, { key: "watch", padding: 3, gap: 3 }), actions, title: it ? jf.nameOf(it) : "Jellyfin", id: "playing", keys: "actions" };
}

// ---- the keys and clicks --------------------------------------------------------------------------------------

const redraw = async (fresh = true, extra: Effect = {}): Promise<Effect> => ({ view: await view(await state(fresh)), ...extra });
const failed = (what: string, e: unknown): Effect => { log(what, e); return toast(`Could not ${what}`, (e as Error).message, "failure"); };

export async function action(id: string, values?: Record<string, string>): Promise<Effect | void> {
  const st = await state(false);
  const s = st.lead;
  const list = st.shelf;
  const at = list.findIndex((it) => it.Id === cursor);
  const playOn = async (itemId: string, fromStart: boolean): Promise<Effect> => {
    const key = keyOfSession(st.targets, s) ?? st.where;
    const t = st.targets.find((x) => x.key === key);
    if (!t) return toast("No device to play on", "Open Jellyfin somewhere first", "failure");
    try { return await redraw(true, { hud: await cast.handoff({ item: itemId }, t.id, fromStart) }); } catch (e) { return failed("play", e); }
  };
  try {
    if (id.startsWith("play:")) { cursor = id.slice(5); return playOn(cursor, false); }
    if (id.startsWith("focus:")) { cursor = id.slice(6); return redraw(false); }
    if (id.startsWith("lead:")) { leadId = id.slice(5); return redraw(false); }
    if (id.startsWith("device:")) {
      const key = id.slice(7), t = st.targets.find((x) => x.key === key);
      if (!t) return redraw();
      if (!s?.NowPlayingItem || keyOfSession(st.targets, s) === key) { where = key; return redraw(false); }
      where = key;
      try { return await redraw(true, { hud: await cast.handoff({ item: s.NowPlayingItem.Id, from: s.Id, at: s.PlayState?.PositionTicks ?? 0 }, t.id, false) }); } catch (e) { return failed("move it", e); }
    }
    switch (id) {
      case "down": if (list.length) cursor = list[(at + 1) % list.length]!.Id; return redraw(false);
      case "up": if (list.length) cursor = list[(Math.max(at, 0) - 1 + list.length) % list.length]!.Id; return redraw(false);
      case "play": case "start": { const it = list[Math.max(at, 0)]; return it ? playOn(it.Id, id === "start") : redraw(false); }
      case "browse": return { push: { extension: EXTENSION, palette: "jellyfin-browse" } };
      case "search": return { push: { extension: EXTENSION, palette: "jellyfin-search" } };
      case "open-pal": return { push: { extension: EXTENSION, palette: "jellyfin" } };
    }
    if (!s?.NowPlayingItem) return redraw(false);
    switch (id) {
      case "playpause": await jf.control(s.Id, "PlayPause"); return redraw();
      case "stop": await jf.control(s.Id, "Stop"); return redraw();
      case "back": case "fwd": await jf.seekTo(s.Id, Math.max(0, position(s) + (id === "fwd" ? SKIP_S : -SKIP_S))); return redraw();
      case "seek": {
        const f = Number(values?.value), dur = (s.NowPlayingItem.RunTimeTicks ?? 0) / 1e7;
        if (Number.isFinite(f) && dur) await jf.seekTo(s.Id, f * dur);
        return redraw();
      }
    }
  } catch (e) { return failed(id === "playpause" ? "pause" : id === "stop" ? "stop" : "seek", e); }
}
