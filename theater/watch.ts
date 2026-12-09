// The Now Playing bar item: Jellyfin from the bar. The strip says what
// plays (paused muted, the position as a fill); the popover is the remote
// and the way back in: what plays with its poster and position, the
// transport (back 30 s, play or pause, forward 30 s, stop, a click on the
// bar seeks), the devices as one row (the one in use lit: a click on
// another moves what plays there, or with nothing playing picks where the
// next title plays), then Continue Watching and Next Up, where Enter or a
// click plays the title on that device from where it was left. Browse and
// Search open the palettes. With nothing playing the item hides, keeping
// its glyph and the same popover for a strip that wants it.
import { imageData, keyHint, row, column, text, toast, POPOVER_W, type Action, type BarItem, type Effect, type View, type ViewNode } from "@zcag/pal";
import { EXTENSION, GLYPH, configured, log, runtime } from "./http.ts";
import * as cast from "./cast.ts";
import * as jf from "./jellyfin.ts";

const SKIP_S = 30, UP_NEXT = 12, STRIP_CHARS = 44, PLAYING_REFRESH_S = 15;
const POSTER = { lead: 84, row: 40 };

/** The session the popover leads with (another one picked by a click), and the device the next title plays on. */
let leadId: string | undefined;
let where: string | undefined;
let cursor: string | undefined;

type State = { sessions: jf.JfSession[]; lead?: jf.JfSession; targets: cast.Target[]; upNext: jf.JfItem[]; where?: string };

const leadOf = (list: jf.JfSession[]) => list.find((s) => s.Id === leadId) ?? list.find((s) => !s.PlayState?.IsPaused) ?? list[0];
const position = (s: jf.JfSession) => (s.PlayState?.PositionTicks ?? 0) / 1e7;
const clock = (sec: number) => { const t = Math.max(0, Math.round(sec)), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`; };
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const keyOfSession = (targets: cast.Target[], s?: jf.JfSession) => targets.find((t) => t.session?.Id === s?.Id)?.key;

async function state(fresh: boolean): Promise<State> {
  const [sessions, targets, resume, next] = await Promise.all([jf.playing(fresh), cast.targets().catch(() => [] as cast.Target[]), jf.resume(fresh).catch(() => [] as jf.JfItem[]), jf.nextUp(fresh).catch(() => [] as jf.JfItem[])]);
  const lead = leadOf(sessions);
  const seen = new Set<string>();
  const upNext: jf.JfItem[] = [];
  for (const it of [...resume, ...next]) {
    const k = it.SeriesId ?? it.Id;
    if (seen.has(k) || it.Id === lead?.NowPlayingItem?.Id) continue;
    seen.add(k);
    upNext.push(it);
  }
  const chosen = targets.some((t) => t.key === where) ? where : keyOfSession(targets, lead) ?? targets.find((t) => t.kind === "tv" || t.name === "Apple TV")?.key ?? targets[0]?.key;
  return { sessions, lead, targets, upNext: upNext.slice(0, UP_NEXT), where: chosen };
}

// ---- the strip ------------------------------------------------------------------------------------------------

/** What plays, the first playing session leading; nothing playing hides with the glyph and the popover kept. */
export async function render(fresh: boolean): Promise<BarItem> {
  if (!configured("jellyfin")) return { hidden: true };
  const st = await state(fresh);
  const menu = { view: await view(st) };
  const states = { watching: st.sessions.length };
  const s = st.lead, it = s?.NowPlayingItem;
  if (!s || !it) return { hidden: true, states, empty: { icon: GLYPH.jellyfin, tooltip: st.upNext.length ? `Nothing playing; ${st.upNext.length} to continue` : "Nothing playing on Jellyfin", menu } };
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

const W = POPOVER_W;

async function leadCard(s: jf.JfSession): Promise<ViewNode> {
  const it = s.NowPlayingItem!;
  const pic = jf.poster(it, POSTER.lead * 2);
  const img = pic ? await imageData(pic) : undefined;
  const side = Math.round(POSTER.lead * 2 / 3);
  const inner = W - side - 3 * 4 - 2 * 8;
  const paused = !!s.PlayState?.IsPaused;
  const dur = (it.RunTimeTicks ?? 0) / 1e7, pos = position(s);
  const tw = dur >= 3600 ? 64 : 48;
  const lines: ViewNode[] = [
    text(`${s.DeviceName ?? s.Client ?? "A device"}${s.Client && s.DeviceName ? ` · ${s.Client}` : ""}`, { size: "xs", color: "muted", width: inner }),
    row([text(it.Name, { style: "title", size: "lg", key: `t-${it.Id}`, width: inner - 64, transition: { enter: "fade" } }), { type: "badge", key: `st-${paused}`, text: paused ? "paused" : "playing", color: paused ? "amber" : "green" }], { key: "title-row", gap: 1 }),
  ];
  if (it.Type === "Episode") lines.push(text([it.SeriesName, it.ParentIndexNumber !== undefined ? `S${it.ParentIndexNumber}E${it.IndexNumber}` : ""].filter(Boolean).join(" · "), { style: "muted", size: "sm", width: inner }));
  else if (it.ProductionYear) lines.push(text(String(it.ProductionYear), { style: "muted", size: "sm", width: inner }));
  if (dur) lines.push(row([text(clock(pos), { style: "mono", size: "xs", width: tw }), { type: "slider", key: "seek", value: Math.min(1, pos / dur), width: inner - 2 * tw - 16, label: "Position", action: "seek", ...(paused && { color: "grey" }) }, text(`-${clock(dur - pos)}`, { style: "mono", size: "xs", width: tw, align: "end" })], { key: "progress", gap: 2 }));
  const cover: ViewNode = img ? { type: "image", key: "cover", src: img, width: side, height: POSTER.lead, mask: "rounded" } : { type: "tile", key: "cover", width: side, height: POSTER.lead, text: "", color: "violet" };
  return row([cover, column(lines, { key: "lines", gap: 1, grow: true, justify: "center" })], { key: "card", gap: 3, padding: 2, surface: "elevated", radius: true, align: "center", minHeight: POSTER.lead + 16 });
}

function transport(s: jf.JfSession): ViewNode {
  const paused = !!s.PlayState?.IsPaused;
  const btn = (key: string, glyph: string, action: string, accent = false): ViewNode => ({ type: "tile", key, width: accent ? 52 : 44, height: 36, text: glyph, color: accent ? "accent" : "neutral", fill: accent ? "solid" : "soft", action });
  return row([
    btn("back", "\u{f045f}", "back"),
    btn("pp", paused ? "\u{f040a}" : "\u{f03e4}", "playpause", true),
    btn("fwd", "\u{f0211}", "fwd"),
    { type: "spacer", key: "gap" },
    btn("stop", "\u{f04db}", "stop"),
  ], { key: "transport", gap: 2, justify: "center" });
}

/** The devices: the one in use (or chosen) lit; a click moves what plays there, or picks where the next title plays. */
function devices(st: State): ViewNode {
  const playingKey = keyOfSession(st.targets, st.lead);
  const chips = st.targets.slice(0, 9).map((t, i): ViewNode => {
    const on = t.key === (playingKey ?? st.where);
    return { type: "tile", key: `dev-${t.key}`, height: 30, width: Math.min(120, Math.max(72, t.name.length * 8 + 28)), text: `${i + 1} ${t.name}`, color: on ? "accent" : "neutral", fill: on ? "solid" : t.kind === "session" ? "soft" : "outline", action: `device:${t.key}` };
  });
  return column([text(playingKey ? "Watching on · a click moves it" : "Plays on", { size: "xs", color: "muted", key: "dev-cap" }), row(chips, { key: "dev-row", gap: 1 })], { key: "devices", gap: 1 });
}

async function upNextRow(it: jf.JfItem, focused: boolean): Promise<ViewNode> {
  const pic = jf.poster(it, POSTER.row * 2);
  const img = pic ? await imageData(pic) : undefined;
  const side = Math.round(POSTER.row * 2 / 3);
  const w = W - side - 64 - 4 * 8;
  const p = jf.progress(it);
  const body: ViewNode[] = [text(jf.nameOf(it), { size: "md", weight: "semibold", width: w })];
  const sub = p > 0.01 ? `${runtime((it.RunTimeTicks ?? 0) - (it.UserData?.PlaybackPositionTicks ?? 0))} left` : it.Type === "Episode" ? "Next episode" : runtime(it.RunTimeTicks);
  if (sub) body.push(text(sub, { size: "xs", color: "muted", width: w }));
  if (p > 0.01) body.push({ type: "progress", key: "p", value: p, width: w });
  const lead: ViewNode = img ? { type: "image", key: "g", src: img, width: side, height: POSTER.row, mask: "rounded" } : text(GLYPH.jellyfin, { key: "g", style: "glyph", size: "md", color: "muted", width: side });
  return row([lead, column(body, { key: "body", gap: 1, grow: true }), text(p > 0.01 ? "resume" : "play", { key: "r", size: "xs", color: "muted", width: 56, align: "end" })],
    { key: `up-${it.Id}`, padding: 1, gap: 2, minHeight: POSTER.row + 8, radius: true, surface: focused ? "elevated" : undefined, selected: focused || undefined, action: `play:${it.Id}`, transition: { enter: "fade", exit: "fade" } });
}

async function view(st: State): Promise<View> {
  const kids: ViewNode[] = [];
  const s = st.lead;
  if (s?.NowPlayingItem) {
    kids.push(await leadCard(s), transport(s));
    const others = st.sessions.filter((x) => x.Id !== s.Id);
    if (others.length) kids.push(column(others.map((o) => row([text(GLYPH.play, { style: "glyph", size: "sm", color: o.PlayState?.IsPaused ? "faint" : "accent" }), text(`${o.UserName ?? ""} on ${o.DeviceName ?? o.Client}: ${jf.nameOf(o.NowPlayingItem!)}`, { size: "xs", color: "muted", width: W - 40 })], { key: `o-${o.Id}`, gap: 1, action: `lead:${o.Id}` })), { key: "others", gap: 0 }));
  } else {
    kids.push(row([text(GLYPH.jellyfin, { style: "glyph", size: "lg", color: "muted" }), text("Nothing playing", { style: "title" })], { key: "idle", gap: 2 }));
  }
  if (st.targets.length) kids.push(devices(st));
  const focus = Math.max(0, st.upNext.findIndex((it) => it.Id === cursor));
  if (st.upNext.length) kids.push(column([text("Continue", { size: "xs", color: "muted", key: "up-cap" }), ...(await Promise.all(st.upNext.map((it, i) => upNextRow(it, i === focus))))], { key: "up", gap: 0 }));
  kids.push(row([...keyHint("enter", "play"), ...(s ? [...keyHint("space", s.PlayState?.IsPaused ? "resume" : "pause"), ...keyHint(["left", "right"], "30 s")] : []), ...keyHint("b", "browse", { action: "browse" }), ...keyHint("/", "search", { action: "search" })], { key: "hints", gap: 1, minHeight: 22 }));
  const devName = (k?: string) => st.targets.find((t) => t.key === k)?.name ?? "a device";
  const actions: Action[] = [
    ...(st.upNext.length ? [{ id: "play", title: `Play on ${devName(keyOfSession(st.targets, s) ?? st.where)}` }, { id: "start", title: "Play from the beginning" }] : []),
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
    { id: "down", title: "Next title", shortcut: ["down", "j"], hidden: true },
    { id: "up", title: "Previous title", shortcut: ["up", "k"], hidden: true },
    ...st.upNext.map((it): Action => ({ id: `play:${it.Id}`, title: `Play ${jf.nameOf(it)}`, hidden: true })),
    ...st.sessions.filter((x) => x.Id !== s?.Id).map((x): Action => ({ id: `lead:${x.Id}`, title: `Show ${x.DeviceName}`, hidden: true })),
  ];
  return { tree: column(kids, { key: "watch", padding: 3, gap: 3 }), actions, title: s?.NowPlayingItem ? jf.nameOf(s.NowPlayingItem) : "Jellyfin", id: "playing", keys: "actions" };
}

// ---- the keys and clicks --------------------------------------------------------------------------------------

const redraw = async (fresh = true, extra: Effect = {}): Promise<Effect> => ({ view: await view(await state(fresh)), ...extra });
const failed = (what: string, e: unknown): Effect => { log(what, e); return toast(`Could not ${what}`, (e as Error).message, "failure"); };

export async function action(id: string, values?: Record<string, string>): Promise<Effect | void> {
  const st = await state(false);
  const s = st.lead;
  const list = st.upNext;
  const at = Math.max(0, list.findIndex((it) => it.Id === cursor));
  const playOn = async (itemId: string, fromStart: boolean): Promise<Effect> => {
    const key = keyOfSession(st.targets, s) ?? st.where;
    const t = st.targets.find((x) => x.key === key);
    if (!t) return toast("No device to play on", "Open Jellyfin somewhere first", "failure");
    try { return await redraw(true, { hud: await cast.handoff({ item: itemId }, t.id, fromStart) }); } catch (e) { return failed("play", e); }
  };
  try {
    if (id.startsWith("play:")) { cursor = id.slice(5); return playOn(cursor, false); }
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
      case "up": if (list.length) cursor = list[(at - 1 + list.length) % list.length]!.Id; return redraw(false);
      case "play": case "start": return list[at] ? playOn(list[at]!.Id, id === "start") : redraw(false);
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
