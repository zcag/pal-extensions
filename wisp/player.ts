// Wisp's Now playing (`/api/v1/player`): the players Wisp hears from (a
// web player of the user's own, a phone's media sessions, a streaming
// account) as pal's `player` control, a Now Playing view with the synced
// lyrics following the song (the view shared with Spotify,
// shared/now-playing/view.ts), and a bar item with the line playing.
//
// One state (`held`): the sessions as Wisp last answered, with the offset
// between Wisp's clock and this one, so a position moves on from `at`
// without asking again. Wisp says `player.changed` on its event stream
// (live.ts) whenever a session starts, stops, changes track or finds its
// lyrics, and the state is read again then; `FOLLOW_MS` is the net while
// something plays and the stream is down.
//
// Spotify's own sessions are left to the `spotify` extension while it is
// on and signed in (its `signed_in` state): it has the Web API's controls,
// search, queue and devices, and a second row for the same playback would
// be noise. Every other session is listed. pal holds one `player` per
// extension, so the one published is the first (Wisp puts the playing ones
// first); the view switches between all of them (`d`, ⌘K).
//
// The view also shows a system player that `media` lists (`args.system`):
// the core's track and position, the lyrics from Wisp's lookup
// (`/api/v1/lyrics`), the transport through `media.control`.
import { bar, controls, errorMessage, extensions, media, state, view as liveView, type Action, type BarCtx, type BarItem, type Ctx, type Effect, type MediaPlayer, type PlayerState, type View } from "@zcag/pal";
import { decode } from "jpeg-js";
import { tintOf, type Tint } from "../shared/now-playing/color.ts";
import { currentLine, fromWisp, type Lyrics } from "../shared/now-playing/lyrics.ts";
import { NOW_VIEW, render as renderNow, type Can, type Layout, type NowState, type Profile, type Status } from "../shared/now-playing/view.ts";
import * as api from "./api.ts";
import { EXT, NotSetUp, Unreachable, configured, log, picture, type MediaSession } from "./api.ts";
import * as live from "./live.ts";

export const PALETTE = "now-playing", LYRIC_ITEM = "lyrics";
const SPOTIFY = "spotify";
/** The lyric line wears Wisp's own mark (nf-md-message_processing_outline, as the inbox does). */
export const GLYPH = { lyrics: "\u{f0687}" };
const FOLLOW_MS = 60_000;
const TICK_MS = 1000;
const SEEK_S = 10, VOLUME_STEP = 5;
/** How long the answer to "does Spotify's extension own Spotify" is kept. */
const OWNS_MS = 30_000;
/** A system player is read again this often while the view shows it; the clock carries it between. */
const SYSTEM_MS = 5000;
const ART_PX = 400;
const FIRST_PAINT_MS = 1500;

// ---- the state -----------------------------------------------------------------------

type Held = { sessions: MediaSession[]; skew: number; at: number };
let held: Held | undefined;
let problem: Status | undefined;
let reading: Promise<Held | undefined> | undefined;

const statusOf = (e: unknown): Status =>
  e instanceof NotSetUp ? { kind: "setup", message: e.message }
  : e instanceof Unreachable ? { kind: "offline", message: e.message }
  : e instanceof api.ApiError && e.status === 404 ? { kind: "old" }
  : { kind: "error", message: errorMessage(e) };

/** The sessions, asked again unless the last answer is younger than `maxAge`. */
export function read(maxAge = 0): Promise<Held | undefined> {
  if (held && Date.now() - held.at < maxAge) return Promise.resolve(held);
  reading ??= api.player()
    .then((v) => { problem = undefined; return (held = { sessions: v.sessions ?? [], skew: Date.now() - Date.parse(v.now), at: Date.now() }); })
    .catch((e) => { problem = statusOf(e); if (!(e instanceof NotSetUp)) log(`player: ${errorMessage(e)}`); if (e instanceof NotSetUp) held = undefined; return held; })
    .finally(() => { reading = undefined; void changed(); });
  return reading;
}

/** Milliseconds into the track now: from `at` on Wisp's clock while playing, held while paused, never past the end. */
export function positionOf(s: MediaSession, skew = held?.skew ?? 0): number {
  const moved = s.playing ? Date.now() - skew - Date.parse(s.at) : 0;
  const p = s.positionMs + Math.max(0, moved);
  return s.track.durationMs ? Math.min(s.track.durationMs, p) : p;
}

let owns: { at: number; yes: boolean } | undefined;
/** Spotify's extension is on and signed in: it shows Spotify's playback, so Wisp's copy of it is left out. */
async function spotifyOwns(): Promise<boolean> {
  if (owns && Date.now() - owns.at < OWNS_MS) return owns.yes;
  const [loaded, signedIn] = await Promise.all([
    extensions.list().then((l) => !!l?.some((e) => e.name === SPOTIFY && e.loaded), () => false),
    state.get("spotify/signed_in", EXT).then((v) => v === true, () => false),
  ]);
  owns = { at: Date.now(), yes: loaded && signedIn };
  return owns.yes;
}
state.onChange("spotify/signed_in", () => { owns = undefined; void changed(); });

const isSpotify = (s: MediaSession) => s.player.toLowerCase() === SPOTIFY;

/** The sessions pal shows: every one, Spotify's out while its extension has them. */
export async function sessions(): Promise<MediaSession[]> {
  const all = held?.sessions ?? [];
  if (!all.some(isSpotify)) return all;
  return (await spotifyOwns()) ? all.filter((s) => !isSpotify(s)) : all;
}

// ---- covers -----------------------------------------------------------------------

type Cover = { data: string; tint?: Tint };
const covers = new Map<string, Promise<Cover | undefined>>();
/** A session's art as a data url with its dominant colour, fetched once per picture with the token. */
function coverOf(s: MediaSession | undefined): Promise<Cover | undefined> {
  if (!s?.art) return Promise.resolve(undefined);
  let p = covers.get(s.art);
  if (!p) {
    p = picture(s.art, ART_PX).then((data) => {
      if (!data) return undefined;
      const [head, b64] = data.split(",", 2);
      return { data, tint: head.includes("image/jpeg") ? tintOf(decode, Buffer.from(b64, "base64")) : undefined };
    });
    covers.set(s.art, p);
    if (covers.size > 16) covers.delete(covers.keys().next().value!);
  }
  return p;
}
const coverNow = new Map<string, Cover | undefined>();
async function warmCover(s: MediaSession | undefined) {
  if (s?.art && !coverNow.has(s.art)) coverNow.set(s.art, await coverOf(s));
}
export const forgetPlayer = () => { held = undefined; covers.clear(); coverNow.clear(); systemLyrics.clear(); owns = undefined; };

// ---- the player control (docs/design/controls.md) ---------------------------------

const artistOf = (s: MediaSession) => (s.track.artists ?? []).join(", ");

function playerState(s: MediaSession | undefined): PlayerState | null {
  if (!s) return null;
  return {
    device: s.device, app: s.player, state: s.playing ? "playing" : "paused", title: s.track.title, artist: artistOf(s) || undefined, album: s.track.album || undefined,
    artwork: s.art ? coverNow.get(s.art)?.data : undefined, position: positionOf(s) / 1000, at: Date.now(), duration: s.track.durationMs ? s.track.durationMs / 1000 : undefined,
    palette: PALETTE, item: LYRIC_ITEM,
  };
}

let said: { sig: string; pos: number; at: number; playing: boolean } | undefined;
async function publish() {
  const lead = (await sessions())[0];
  await warmCover(lead);
  const s = playerState(lead);
  const sig = JSON.stringify(s && { ...s, position: undefined, at: undefined });
  if (said?.sig === sig && (!s || Math.abs(said.pos + (said.playing ? (s.at! - said.at) / 1000 : 0) - s.position!) < 2)) return;
  said = { sig, pos: s?.position ?? 0, at: s?.at ?? 0, playing: s?.state === "playing" };
  await controls.publish("player", s, EXT).catch((e) => log(`player: ${errorMessage(e)}`));
}

let following: ReturnType<typeof setTimeout> | undefined;
/** Something changed: the control, the strip and an open view hear it; while a session plays, a look every `FOLLOW_MS` is the net under the stream. */
async function changed() {
  await publish();
  bar.refresh(LYRIC_ITEM, EXT).catch(() => {});
  if (viewPalette) void push();
  clearTimeout(following);
  following = (await sessions()).some((s) => s.playing) ? setTimeout(() => void read(0), FOLLOW_MS) : undefined;
}

/** One command on a session, refused when the player does not take it; Wisp says `player.changed` after, and the state is read again at once too. */
async function command(s: MediaSession, c: api.MediaCommand): Promise<void> {
  if (!s.can.includes(c.op)) throw new Error(`${s.player} cannot ${c.op === "seek" ? "seek" : c.op} from here`);
  await api.control(s.key, c);
  await read(0);
}

const lead = async (): Promise<MediaSession> => {
  const s = (await sessions())[0];
  if (!s) throw new Error("Nothing plays on Wisp");
  return s;
};
export const controlHandlers = {
  play_pause: async () => { const s = await lead(); await command(s, { op: s.playing ? "pause" : "play" }); },
  next: async () => command(await lead(), { op: "next" }),
  previous: async () => command(await lead(), { op: "previous" }),
  seek: async (seconds: number) => command(await lead(), { op: "seek", positionMs: Math.max(0, Math.round(seconds * 1000)) }),
};

// ---- the view ---------------------------------------------------------------------

/** What the view shows: one of Wisp's sessions by key, or a system player `media` lists. */
type Target = { session?: string; system?: string };
let target: Target = {};

const STATUS_TEXT: Record<string, [string, string]> = {
  setup: ["Wisp is not set up", "Settings › Extensions › Wisp: the server's address and a token"],
  offline: ["Wisp is unreachable", "Check the network; Enter tries again"],
  old: ["This Wisp has no Now playing", "Update the Wisp server; Enter tries again"],
  error: ["Wisp did not answer", "Enter tries again"],
  nothing: ["Nothing playing", "Wisp shows what its players report: a web player of yours, a phone, a streaming account"],
  gone: ["That player stopped", "Enter shows what plays now"],
};

const capsOf = (s: MediaSession): Can => {
  const has = (op: api.MediaOp) => s.can.includes(op);
  return { toggle: has(s.playing ? "pause" : "play"), next: has("next"), previous: has("previous"), seek: has("seek"), volume: has("volume"), shuffle: has("shuffle"), repeat: has("repeat"), like: false, queue: false, devices: false };
};

const REPEAT: Record<string, NowState["repeat"]> = { all: "context", one: "track" };
const lyricsOf = (s: MediaSession): Lyrics | null | undefined => (s.lyricsState === "looking" ? undefined : s.lyricsState === "none" ? null : fromWisp(s.lyrics));

function profile(others: MediaSession[], open?: string, extra: Action[] = []): Profile {
  return {
    statusText: STATUS_TEXT,
    statusActions: (st) => [st.kind === "setup" ? { id: "settings", title: "Open Wisp settings" } : st.kind === "gone" ? { id: "lead", title: "Show what plays now" } : { id: "retry", title: "Try again" }],
    missing: "No lyrics found",
    lrclib: true,
    open,
    extra: [
      ...(others.length ? [{ id: "next-player", title: "Next player", shortcut: "d" }] : []),
      ...others.map((o) => ({ id: `use:${o.key}`, title: `Show ${o.player}${o.device ? ` on ${o.device}` : ""}` })),
      ...extra,
    ],
  };
}

/** The session the view is on: the one picked, else the first. */
async function picked(): Promise<{ s?: MediaSession; all: MediaSession[]; gone: boolean }> {
  const all = await sessions();
  if (target.session) {
    const s = all.find((x) => x.key === target.session);
    return s ? { s, all, gone: false } : { all, gone: true };
  }
  return { s: all[0], all, gone: false };
}

function sessionState(s: MediaSession, layout: Layout): NowState {
  const c = s.art ? coverNow.get(s.art) : undefined;
  return {
    layout, playing: s.playing, position: Math.floor(positionOf(s) / 100) / 10, shuffle: !!s.shuffle, repeat: REPEAT[s.repeat ?? ""] ?? "off",
    track: { id: s.track.id ?? `${s.key}:${s.track.title}`, name: s.track.title, artist: artistOf(s), album: s.track.album ?? "", duration: s.track.durationMs ?? 0 },
    device: s.device ? { name: s.device, volume: s.volume ?? null } : undefined,
    lyrics: lyricsOf(s), cover: c?.data, tint: c?.tint, can: capsOf(s),
  };
}

// A system player (media's row): the core's track, Wisp's lyrics by title and artist.
type System = { p: MediaPlayer; at: number };
let system: System | undefined;
const systemLyrics = new Map<string, Promise<Lyrics | null | undefined>>();
const systemKey = (p: MediaPlayer) => `${p.title}|${p.artist}|${Math.round(p.duration ?? 0)}`;

async function readSystem(id: string, maxAge = SYSTEM_MS): Promise<MediaPlayer | undefined> {
  if (system?.p.id === id && Date.now() - system.at < maxAge) return system.p;
  const p = (await media.nowPlaying()).players.find((x) => x.id === id);
  system = p ? { p, at: Date.now() } : undefined;
  return p;
}
function systemLyricsOf(p: MediaPlayer): Promise<Lyrics | null | undefined> {
  const k = systemKey(p);
  let l = systemLyrics.get(k);
  if (!l) {
    l = api.lyrics({ title: p.title ?? "", artist: p.artist ?? undefined, album: p.album ?? undefined, durationMs: p.duration ? p.duration * 1000 : undefined })
      .then(fromWisp, (e) => { log(`lyrics: ${errorMessage(e)}`); systemLyrics.delete(k); return undefined; });
    systemLyrics.set(k, l);
    if (systemLyrics.size > 32) systemLyrics.delete(systemLyrics.keys().next().value!);
  }
  return l;
}
const settledLyrics = new Map<string, Lyrics | null | undefined>();

async function systemState(id: string, layout: Layout, wait: number): Promise<NowState> {
  const base: NowState = { layout, playing: false, position: 0, shuffle: false, repeat: "off" };
  const p = await readSystem(id).catch(() => undefined);
  if (!p?.title) return { ...base, status: { kind: "gone" } };
  if (!configured()) return { ...base, status: { kind: "setup" } };
  const k = systemKey(p);
  const looking = systemLyricsOf(p).then((l) => { settledLyrics.set(k, l); return l; });
  if (!settledLyrics.has(k)) await Promise.race([looking, Bun.sleep(wait)]);
  const moved = p.state === "playing" && system ? (Date.now() - system.at) / 1000 : 0;
  return {
    ...base, playing: p.state === "playing", position: Math.min(p.duration ?? Infinity, (p.position ?? 0) + moved),
    track: { id: `system:${k}`, name: p.title, artist: p.artist ?? "", album: p.album ?? "", duration: (p.duration ?? 0) * 1000 },
    lyrics: settledLyrics.get(k), can: { toggle: true, next: true, previous: true, seek: false, volume: false, shuffle: false, repeat: false, like: false, queue: false, devices: false },
  };
}

/** The view for the target, the cover and the lyrics waited for at most `wait` ms. */
export async function nowView(layout: Layout, wait = FIRST_PAINT_MS): Promise<View> {
  if (target.system) {
    const st = await systemState(target.system, layout, wait);
    return renderNow(st, profile([], undefined, st.track ? [{ id: "wisp-players", title: "Wisp's players" }] : []));
  }
  if (!held && !problem) await read(0);
  const { s, all, gone } = await picked();
  const base: NowState = { layout, playing: false, position: 0, shuffle: false, repeat: "off" };
  if (!s) return renderNow({ ...base, status: gone ? { kind: "gone" } : problem ?? { kind: "nothing" } }, profile([]));
  if (s.art && !coverNow.has(s.art)) await Promise.race([warmCover(s), Bun.sleep(wait)]);
  return renderNow(sessionState(s, layout), profile(all.filter((o) => o.key !== s.key), s.track.link ? `Open in ${s.player}` : undefined));
}

/** The palette's `view`: a push from `media` names a system player, else a session, else the first. */
export async function openView(ctx?: Ctx): Promise<View> {
  const a = (ctx?.args ?? {}) as Target;
  target = a.system ? { system: String(a.system) } : a.session ? { session: String(a.session) } : {};
  if (!a.system) await read(0);
  return nowView("wide");
}

const lrclibUrl = (name: string, artist: string) => `https://lrclib.net/search?${new URLSearchParams({ q: `${artist} ${name}` })}`;

/** One of the view's actions; answers the next tree, or a copy/open. */
export async function act(action: string, layout: Layout): Promise<Effect> {
  const again = async () => ({ view: await nowView(layout, 400) });
  const fail = async (title: string, e: unknown): Promise<Effect> => ({ ...(await again()), toast: { title, message: errorMessage(e), style: "failure" } });
  switch (action) {
    case "retry": await read(0); return again();
    case "settings": return { open: "pal://settings/extensions?anchor=extensions:wisp:url" };
    case "lead": case "wisp-players": target = {}; await read(0); return again();
    case "next-player": {
      const all = await sessions();
      const i = all.findIndex((x) => x.key === (target.session ?? all[0]?.key));
      if (all.length) target = { session: all[(i + 1) % all.length].key };
      return again();
    }
  }
  if (action.startsWith("use:")) { target = { session: action.slice(4) }; return again(); }
  if (target.system) return systemAct(target.system, action, again, fail);
  const { s } = await picked();
  if (!s) return again();
  const pos = positionOf(s);
  try {
    switch (action) {
      case "toggle": await command(s, { op: s.playing ? "pause" : "play" }); break;
      case "next": await command(s, { op: "next" }); break;
      case "previous": await command(s, { op: "previous" }); break;
      case "forward": case "back": {
        const to = Math.max(0, Math.min(s.track.durationMs ?? Infinity, pos + (action === "forward" ? SEEK_S : -SEEK_S) * 1000));
        await command(s, { op: "seek", positionMs: Math.round(to) });
        break;
      }
      case "vol-up": case "vol-down": await command(s, { op: "volume", volume: Math.max(0, Math.min(100, (s.volume ?? 50) + (action === "vol-up" ? VOLUME_STEP : -VOLUME_STEP))) }); break;
      case "shuffle": await command(s, { op: "shuffle", shuffle: !s.shuffle }); break;
      case "repeat": await command(s, { op: "repeat", repeat: s.repeat === "all" ? "one" : s.repeat === "one" ? "off" : "all" }); break;
      case "copy": {
        const synced = lyricsOf(s)?.synced;
        return { copy: (synced?.length && currentLine(synced, pos / 1000)) || `${artistOf(s)} - ${s.track.title}` };
      }
      case "open": return s.track.link ? { open: s.track.link } : { keep: true };
      case "lrclib": return { open: lrclibUrl(s.track.title, s.track.artists?.[0] ?? "") };
    }
  } catch (e) { return fail(`Could not ${action === "toggle" ? (s.playing ? "pause" : "play") : action.replace("-", " ")}`, e); }
  return again();
}

async function systemAct(id: string, action: string, again: () => Promise<Effect>, fail: (t: string, e: unknown) => Promise<Effect>): Promise<Effect> {
  const p = await readSystem(id).catch(() => undefined);
  if (!p) return again();
  try {
    switch (action) {
      case "toggle": await media.control(id, "play_pause"); break;
      case "next": await media.control(id, "next"); break;
      case "previous": await media.control(id, "previous"); break;
      case "copy": {
        const synced = settledLyrics.get(systemKey(p))?.synced;
        const pos = (p.position ?? 0) + (p.state === "playing" && system ? (Date.now() - system.at) / 1000 : 0);
        return { copy: (synced?.length && currentLine(synced, pos)) || `${p.artist ?? ""} - ${p.title ?? ""}` };
      }
      case "lrclib": return { open: lrclibUrl(p.title ?? "", p.artist ?? "") };
    }
  } catch (e) { return fail(`Could not ${action}`, e); }
  await readSystem(id, 0).catch(() => undefined);
  return again();
}

// ---- live pushes while the view is on top -------------------------------------------

let viewPalette: string | undefined;
let lastPushed: string | undefined;
let tick: ReturnType<typeof setInterval> | undefined;

async function push() {
  if (!viewPalette) return;
  try {
    const v = await nowView("wide", 200);
    const key = JSON.stringify(v);
    if (key === lastPushed) return;
    lastPushed = key;
    await liveView.update(v, { extension: EXT, palette: viewPalette });
  } catch (e) { log(`now: ${errorMessage(e)}`); }
}

liveView.onShown((ev) => {
  if (ev.palette && ev.id === NOW_VIEW) {
    viewPalette = ev.palette;
    lastPushed = undefined;
    tick ??= setInterval(() => void push(), TICK_MS);
  }
}, EXT);
liveView.onHidden((ev) => {
  if (ev.palette && ev.id === NOW_VIEW && viewPalette === ev.palette) { viewPalette = undefined; clearInterval(tick); tick = undefined; }
}, EXT);

// ---- the lyric line on the bar ----------------------------------------------------------

let lineTimer: ReturnType<typeof setTimeout> | undefined;

/** The line playing on the strip while a session with synced lyrics plays, hidden otherwise; the popover is the compact view. A timer at the next line's time draws it again. */
export async function renderLyricItem(ctx?: BarCtx): Promise<BarItem> {
  clearTimeout(lineTimer);
  lineTimer = undefined;
  if (ctx?.reason !== "update" && ctx?.reason !== "every") await read(5000);
  else if (!held) await read(0);
  const s = (await sessions())[0];
  const empty = { icon: GLYPH.lyrics, tooltip: s ? `${artistOf(s)} - ${s.track.title}, paused` : "Nothing playing on Wisp" };
  if (!s?.playing) return { hidden: true, empty };
  const synced = lyricsOf(s)?.synced;
  const pos = positionOf(s) / 1000;
  const line = synced?.length ? currentLine(synced, pos) : undefined;
  const nextAt = synced?.find((x) => x.at > pos)?.at;
  if (nextAt !== undefined) lineTimer = setTimeout(() => { renderLyricItem().then((i) => bar.update(LYRIC_ITEM, i, EXT)).catch((e) => log(`lyric line: ${errorMessage(e)}`)); }, Math.max(0, (nextAt - pos) * 1000) + 20);
  const saved = target;
  target = { session: s.key };
  const menu = { view: await nowView("compact", 400) };
  target = saved;
  return {
    icon: GLYPH.lyrics, title: (line ?? `${s.track.title} · ${artistOf(s)}`).slice(0, 64), tooltip: `${artistOf(s)} - ${s.track.title}${s.device ? ` (${s.device})` : ""}`,
    menu, empty, ...(nextAt !== undefined && { refresh: Math.max(1, Math.ceil(nextAt - pos)) }),
  };
}

/** The popover's actions run on the session the strip shows. */
export async function lyricItemAction(action: string): Promise<Effect> {
  const s = (await sessions())[0];
  const saved = target;
  target = s ? { session: s.key } : {};
  try {
    const r = await act(action, "compact");
    if (r.view) { const { view: _v, ...rest } = r; return { ...rest, keep: true }; }
    return r;
  } finally { target = saved; }
}

// ---- start -----------------------------------------------------------------------

live.listen((ev) => { if (ev.type === "player.changed") void read(0); });

/** Reads once and follows the stream when Wisp is set up. */
export function startPlayer() {
  if (!configured()) { void changed(); return; }
  live.start();
  void read(0);
}

export function stopPlayer() {
  clearTimeout(following); following = undefined;
  clearTimeout(lineTimer); lineTimer = undefined;
  clearInterval(tick); tick = undefined; viewPalette = undefined;
}
