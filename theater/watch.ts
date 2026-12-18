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
import { clock, imageData, keyHint, now, row, column, text, toast, view as live, POPOVER_W, type Action, type BarItem, type Effect, type View, type ViewNode } from "@zcag/pal";
import { EXTENSION, GLYPH, configured, log, runtime } from "./http.ts";
import * as art from "./art.ts";
import * as cast from "./cast.ts";
import * as jf from "./jellyfin.ts";

const ITEM = "playing", SKIP_S = 30, STRIP_CHARS = 44, PLAYING_REFRESH_S = 15, TICK_MS = 1000, FRESH_EVERY = 5;
/** Within this of the end an episode offers the next one, credits segment or not. */
const NEXT_AT_S = 60;
/** Paused this long, the item leaves the strip as if nothing played (its glyph kept for a strip that wants it). */
const PAUSED_HIDE_MS = 120_000;
/** Credits shorter than this are not worth a time of their own next to the end. */
const CREDITS_MIN_S = 120;
const W = POPOVER_W, GAP = 8, COLS = 4, DEVICE_COLS = 3, HERO_H = 156;
const SHELF = { playing: COLS, idle: 2 * COLS };
const PW = Math.floor((W - (COLS - 1) * GAP) / COLS), PH = Math.round(PW * 1.5);
/** Jellyfin's purple, faint: the card of the device in use. */
const LIT = "#aa5cc338";

/** The session the popover leads with (another one picked by a click), the device the next title plays on, the shelf's cursor, the track list open. */
let leadId: string | undefined;
let where: string | undefined;
let cursor: string | undefined;
let picking: "audio" | "subs" | undefined;

type State = { sessions: jf.JfSession[]; lead?: jf.JfSession; targets: cast.Target[]; shelf: jf.JfItem[]; where?: string; segments: jf.JfSegment[]; nextEp?: jf.JfItem };
type Part = { kind: jf.JfSegment["Type"] | "Main"; from: number; to: number };
/** The segments a button skips, by what the button calls them. */
const SKIPPABLE: Partial<Record<Part["kind"], string>> = { Intro: "intro", Recap: "recap", Preview: "preview", Commercial: "ad" };

const leadOf = (list: jf.JfSession[]) => list.find((s) => s.Id === leadId) ?? list.find((s) => !s.PlayState?.IsPaused) ?? list[0];
/** Where it is now: the position read, moved on by the time since while it plays. */
const position = (s: jf.JfSession) => {
  const read = (s.PlayState?.PositionTicks ?? 0) / 1e7, dur = (s.NowPlayingItem?.RunTimeTicks ?? 0) / 1e7;
  const at = s.PlayState?.IsPaused ? read : read + Math.max(0, now() - jf.sessionsAt) / 1000;
  return dur ? Math.min(dur, at) : at;
};
const hms = (sec: number) => { const t = Math.max(0, Math.round(sec)), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`; };
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const keyOfSession = (targets: cast.Target[], s?: jf.JfSession) => (s ? targets.find((t) => t.session?.Id === s.Id)?.key : undefined);
const chunks = <T>(list: T[], n: number) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

async function state(fresh: boolean): Promise<State> {
  const [sessions, targets, resume, next] = await Promise.all([jf.playing(fresh), cast.targets(fresh).catch(() => [] as cast.Target[]), jf.resume(fresh).catch(() => [] as jf.JfItem[]), jf.nextUp(fresh).catch(() => [] as jf.JfItem[])]);
  const lead = leadOf(sessions), it = lead?.NowPlayingItem;
  const [segments, eps] = it ? await Promise.all([jf.segments(it.Id), it.Type === "Episode" && it.SeriesId ? jf.episodes(it.SeriesId).catch(() => [] as jf.JfItem[]) : []]) : [[], []];
  const at = it ? eps.findIndex((e) => e.Id === it.Id) : -1;
  const seen = new Set<string>();
  const shelf: jf.JfItem[] = [];
  for (const it of [...resume, ...next]) {
    const k = it.SeriesId ?? it.Id;
    if (seen.has(k) || it.Id === lead?.NowPlayingItem?.Id) continue;
    seen.add(k);
    shelf.push(it);
  }
  const chosen = targets.some((t) => t.key === where) ? where : keyOfSession(targets, lead) ?? targets.find((t) => t.kind === "tv" || t.name === "Apple TV")?.key ?? targets[0]?.key;
  return { sessions, lead, targets, shelf: shelf.slice(0, it ? SHELF.playing : SHELF.idle), where: chosen, segments, ...(at >= 0 && eps[at + 1] && { nextEp: eps[at + 1] }) };
}

// ---- the strip ------------------------------------------------------------------------------------------------

/** The session and title paused, and since when. */
let pausedOn: string | undefined, pausedAt = 0;

/** What plays, the first playing session leading; nothing playing, or paused for `PAUSED_HIDE_MS`, hides with the glyph and the popover kept. */
export async function render(fresh: boolean): Promise<BarItem> {
  if (!configured("jellyfin")) return { hidden: true };
  const st = await state(fresh);
  const menu = { view: await view(st) };
  const states = { watching: st.sessions.length };
  const s = st.lead, it = s?.NowPlayingItem;
  const paused = !!s?.PlayState?.IsPaused;
  const pause = paused ? `${s!.Id}\0${it?.Id}` : undefined;
  if (pause !== pausedOn) [pausedOn, pausedAt] = [pause, Date.now()];
  if (!s || !it || (paused && Date.now() - pausedAt >= PAUSED_HIDE_MS)) return { hidden: true, states, empty: { icon: GLYPH.jellyfin, tooltip: st.shelf.length ? `Nothing playing; ${st.shelf.length} to continue` : "Nothing playing on Jellyfin", menu }, ...(paused && { refresh: PLAYING_REFRESH_S }) };
  return {
    icon: paused ? GLYPH.pause : GLYPH.play,
    title: cut(jf.nameOf(it), STRIP_CHARS),
    ...(paused && { color: "muted" as const }),
    ...(it.RunTimeTicks && { progress: Math.min(1, position(s) * 1e7 / it.RunTimeTicks) }),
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

/** The item cut at its segments (seconds), the stretches between them `Main`. */
function partsOf(dur: number, segments: jf.JfSegment[]): Part[] {
  const out: Part[] = [];
  let at = 0;
  for (const g of [...segments].sort((a, b) => a.StartTicks - b.StartTicks)) {
    const from = Math.max(at, g.StartTicks / 1e7), to = Math.min(dur, g.EndTicks / 1e7);
    if (to - from < 1) continue;
    if (from - at >= 1) out.push({ kind: "Main", from: at, to: from });
    out.push({ kind: g.Type, from, to });
    at = to;
  }
  if (dur - at >= 1 || !out.length) out.push({ kind: "Main", from: at, to: dur });
  return out;
}
const partAt = (parts: Part[], pos: number) => Math.max(0, parts.findIndex((p) => pos >= p.from && pos < p.to));

/**
 * The position: one bar a part per segment (an intro, the credits: grey,
 * a click on one jumps to it), the part playing a slider a click seeks on;
 * the time in and the time left, the clock when the credits roll and when
 * it ends.
 */
function timeline(s: jf.JfSession, st: State): ViewNode[] {
  const it = s.NowPlayingItem!, dur = (it.RunTimeTicks ?? 0) / 1e7, pos = position(s), paused = !!s.PlayState?.IsPaused;
  if (!dur) return [];
  const at = (sec: number) => clock(now() + (sec - pos) * 1000);
  const parts = partsOf(dur, st.segments), cur = partAt(parts, pos);
  const outro = st.segments.find((g) => g.Type === "Outro");
  const credits = outro ? outro.StartTicks / 1e7 : (it.Chapters?.find((c) => /credit/i.test(c.Name ?? ""))?.StartPositionTicks ?? 0) / 1e7;
  const mid = [credits > pos && dur - credits > CREDITS_MIN_S ? `credits ${at(credits)}` : "", paused ? "" : `ends ${at(dur)}`].filter(Boolean).join("  ·  ");
  const bar = row(parts.map((p, i): ViewNode => {
    const len = Math.max(1, p.to - p.from), value = Math.min(1, Math.max(0, (pos - p.from) / len));
    const color = p.kind === "Main" && !paused ? "violet" : "grey";
    return i === cur
      ? { type: "stack", key: `part-${i}`, flex: len, children: [{ type: "slider", key: "seek", value, label: "Position", action: "seek", color }] }
      : { type: "stack", key: `part-${i}`, flex: len, action: `jump:${i}`, children: [{ type: "progress", key: `fill-${i}`, value, color }] };
  }), { key: "parts", gap: 1, width: W });
  const here = SKIPPABLE[parts[cur]!.kind] ?? (parts[cur]!.kind === "Outro" ? "credits" : "");
  return [
    bar,
    row([text(hms(pos), { style: "mono", size: "xs", color: "muted", width: 64 }), text(here || mid, { key: here ? `in-${here}` : "mid", size: "xs", color: here ? "violet" : "muted", align: "center", width: W - 128 }), text(`-${hms(dur - pos)}`, { style: "mono", size: "xs", color: "muted", width: 64, align: "end" })], { key: "times", gap: 0, justify: "between" }),
  ];
}

/** In an intro, a recap or an ad: a button past it; in the credits or the last minute of an episode: the next one. */
function skipper(s: jf.JfSession, st: State): ViewNode | undefined {
  const it = s.NowPlayingItem!, dur = (it.RunTimeTicks ?? 0) / 1e7, pos = position(s);
  if (!dur) return;
  const p = partsOf(dur, st.segments)[partAt(partsOf(dur, st.segments), pos)]!;
  const skip = SKIPPABLE[p.kind];
  if (skip) return { type: "tile", key: `skip-${p.kind}`, width: W, height: 40, text: `\u{f04ad}  Skip ${skip}`, sub: `${hms(p.to - pos)} left of it`, color: "violet", fill: "solid", action: "skip", transition: { enter: "pop" } };
  const n = st.nextEp;
  if (n && (p.kind === "Outro" || dur - pos <= NEXT_AT_S)) return { type: "tile", key: "next-ep", width: W, height: 40, text: `\u{f04ad}  Next: S${n.ParentIndexNumber ?? "?"} E${n.IndexNumber ?? "?"} ${n.Name}`, color: "violet", fill: "solid", action: "next-ep", transition: { enter: "pop" } };
}

const NOT_A_NAME = /^(SUBRIP|SRT|ASS|SSA|PGSSUB|PGS|VOBSUB|DVDSUB|WEBVTT|MOV_TEXT|TTML|Default|External|Undefined)$/i;
const CHANNELS = /^(\d\.\d|Stereo|Mono)$/i;
/** A track as people say it: an audio track's language and channels ("English · 5.1"), a subtitle's language and kind ("SDH · English"). */
function trackName(m: jf.JfStream): string {
  const parts = (m.DisplayTitle ?? m.Language ?? "").split(" - ").map((x) => x.trim()).filter(Boolean);
  const name = m.Type === "Audio" ? [parts[0], parts.find((x) => CHANNELS.test(x))] : parts.filter((x) => !NOT_A_NAME.test(x) && !/hearing impaired/i.test(x));
  return name.filter(Boolean).join(" · ") || `Track ${m.Index}`;
}
/** The audio and subtitle tracks the client lets us switch, with the one on: the played one, else the default; a client that does not say which subtitle is on leaves `subOn` unknown. */
function tracksOf(s: jf.JfSession) {
  const it = s.NowPlayingItem, can = (c: string) => !!s.SupportedCommands?.includes(c);
  const of = (type: string) => (it?.MediaStreams ?? []).filter((m) => m.Type === type);
  const audio = can("SetAudioStreamIndex") ? of("Audio") : [], subs = can("SetSubtitleStreamIndex") ? of("Subtitle") : [];
  const audioOn = s.PlayState?.AudioStreamIndex ?? audio.find((m) => m.IsDefault)?.Index ?? audio[0]?.Index;
  const subOn = s.PlayState?.SubtitleStreamIndex;
  return { audio: audio.length > 1 ? audio : [], subs, audioOn, subOn };
}

/** A pill a click runs: a glyph and a line, lit when on. */
const pill = (key: string, glyph: string, label: string, width: number, on: boolean, action: string): ViewNode => row([
  text(glyph, { style: "glyph", size: "sm", color: on ? "violet" : "muted", width: 16 }),
  text(label, { size: "sm", weight: on ? "semibold" : "medium", width: width - 16 - 3 * 8 }),
], { key, width, padding: 2, gap: 2, radius: true, surface: on ? LIT : "sunken", action });

/** Audio and subtitles as two pills saying what is on; a click opens the choices in the art's place. */
function trackPills(s: jf.JfSession): ViewNode[] {
  const t = tracksOf(s);
  if (!t.audio.length && !t.subs.length) return [];
  const w = t.audio.length && t.subs.length ? Math.floor((W - GAP) / 2) : W, on = t.subs.find((m) => m.Index === t.subOn);
  return [row([
    ...(t.audio.length ? [pill("pill-audio", "\u{f057e}", trackName(t.audio.find((m) => m.Index === t.audioOn) ?? t.audio[0]!), w, picking === "audio", "tracks:audio")] : []),
    ...(t.subs.length ? [pill("pill-subs", "\u{f0a16}", on ? trackName(on) : t.subOn === -1 ? "Subtitles off" : "Subtitles", w, picking === "subs", "tracks:subs")] : []),
  ], { key: "tracks", gap: 2 })];
}

/** The tracks to switch to, the one on lit, three a row; drawn where the art is while open. */
function trackChoices(s: jf.JfSession): ViewNode | undefined {
  const t = tracksOf(s);
  const list = picking === "audio" ? t.audio.map((m) => [m.Index, trackName(m)] as const) : picking === "subs" && t.subs.length ? [[-1, "Off"] as const, ...t.subs.map((m) => [m.Index, trackName(m)] as const)] : [];
  if (!list.length) return;
  const cur = picking === "audio" ? t.audioOn : t.subOn, cw = Math.floor((W - 2 * GAP) / 3);
  return column([
    text(picking === "audio" ? "AUDIO" : "SUBTITLES", { size: "xs", weight: "semibold", color: "violet" }),
    ...chunks(list.map(([i, name]) => pill(`${picking}-${i}`, i === cur ? GLYPH.check : "", name, cw, i === cur, `${picking}:${i}`)), 3).map((line, r) => row(line, { key: `choices-${r}`, gap: 2 })),
  ], { key: `choices-${picking}`, gap: 2, minHeight: HERO_H, transition: { enter: "fade" } });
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
    const skip = skipper(s, st);
    kids.push(playsOn(s, st), trackChoices(s) ?? await heroArt(it), titles(it), column(timeline(s, st), { key: "timeline", gap: 1 }), ...(skip ? [skip] : []), transport(s), ...trackPills(s));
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
      ...playingActions(s, st),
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

/** The keys of what the popover shows while something plays: skip or next, the parts to jump to, the tracks. */
function playingActions(s: jf.JfSession, st: State): Action[] {
  const it = s.NowPlayingItem, dur = (it?.RunTimeTicks ?? 0) / 1e7;
  if (!it || !dur) return [];
  const parts = partsOf(dur, st.segments), cur = partAt(parts, position(s)), skip = skipper(s, st) as { action?: string } | undefined;
  const t = tracksOf(s);
  const list = picking === "audio" ? t.audio.map((m) => m.Index) : picking === "subs" ? [-1, ...t.subs.map((m) => m.Index)] : [];
  return [
    ...(skip?.action === "skip" ? [{ id: "skip", title: `Skip the ${SKIPPABLE[parts[cur]!.kind]}`, shortcut: "s" }] : []),
    ...(skip?.action === "next-ep" ? [{ id: "next-ep", title: "Play the next episode", shortcut: "n" }] : []),
    ...parts.map((p, i): Action => ({ id: `jump:${i}`, title: `Jump to ${p.kind === "Main" ? "the episode" : SKIPPABLE[p.kind] ?? "the credits"}`, hidden: true })).filter((_, i) => i !== cur),
    ...(t.audio.length ? [{ id: "tracks:audio", title: "Audio track", shortcut: "a" }] : []),
    ...(t.subs.length ? [{ id: "tracks:subs", title: "Subtitles", shortcut: "c" }] : []),
    ...list.map((i): Action => ({ id: `${picking}:${i}`, title: `Track ${i}`, hidden: true })),
  ];
}

// ---- the live popover: the position moves every second while it is open ------------------------------------

let ticker: ReturnType<typeof setInterval> | undefined, ticks = 0;
export function stopTick() { clearInterval(ticker); ticker = undefined; }
async function tick() {
  try {
    const fresh = ++ticks % FRESH_EVERY === 0, st = await state(fresh);
    if (!fresh && !(st.lead?.NowPlayingItem && !st.lead.PlayState?.IsPaused)) return;
    await live.update(await view(st), { bar: ITEM, extension: EXTENSION });
  } catch (e) { log("tick", e); }
}
live.onShown((ev) => { if (ev.bar === ITEM) ticker ??= setInterval(tick, TICK_MS); }, EXTENSION);
live.onHidden((ev) => { if (ev.bar === ITEM) { stopTick(); picking = undefined; } }, EXTENSION);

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
    const dur = (s.NowPlayingItem.RunTimeTicks ?? 0) / 1e7, parts = partsOf(dur, st.segments), cur = parts[partAt(parts, position(s))]!;
    if (id.startsWith("jump:")) { const p = parts[Number(id.slice(5))]; if (p) await jf.seekTo(s.Id, p.from); return redraw(); }
    if (id.startsWith("tracks:")) { picking = picking === id.slice(7) ? undefined : id.slice(7) as "audio" | "subs"; return redraw(false); }
    if (/^(audio|subs):-?\d+$/.test(id)) {
      const [kind, n] = id.split(":") as ["audio" | "subs", string];
      await jf.command(s.Id, kind === "audio" ? "SetAudioStreamIndex" : "SetSubtitleStreamIndex", { Index: n });
      s.PlayState = { ...s.PlayState, [kind === "audio" ? "AudioStreamIndex" : "SubtitleStreamIndex"]: Number(n) };
      picking = undefined;
      return redraw(false);
    }
    switch (id) {
      case "skip": await jf.seekTo(s.Id, cur.to); return redraw();
      case "next-ep": if (!st.nextEp) return redraw(); try { return await redraw(true, { hud: await cast.handoff({ item: st.nextEp.Id }, `session:${s.Id}`, true) }); } catch (e) { return failed("play the next episode", e); }
      case "playpause": await jf.control(s.Id, "PlayPause"); return redraw();
      case "stop": await jf.control(s.Id, "Stop"); return redraw();
      case "back": case "fwd": await jf.seekTo(s.Id, Math.max(0, position(s) + (id === "fwd" ? SKIP_S : -SKIP_S))); return redraw();
      case "seek": {
        const f = Number(values?.value);
        if (Number.isFinite(f) && dur) await jf.seekTo(s.Id, cur.from + f * (cur.to - cur.from));
        return redraw();
      }
    }
  } catch (e) { return failed(id === "playpause" ? "pause" : id === "stop" ? "stop" : "seek", e); }
}
