// What plays on every device a Now server hears from (lirik's Now playing
// today: Spotify, YouTube on a TV or in a browser, a phone's players, a web
// player of your own), each the same way, as four things: the bar item
// `playing` (the lyric line playing, else the track; hidden while nothing
// plays) with the compact view as its popover; the Now Playing view
// (`now-playing`, the one shared with Spotify, shared/now-playing/view.ts)
// with the synced lyrics following the song; the root's Now row
// (`suggest`); and the `player` control (docs/design/controls.md), so
// media lists it and leaves the bar to this item.
//
// One state (`held`): the sessions as the server last said, with the offset
// between its clock and this one, so a position moves on from `at` without
// asking again. The server's live stream (live.ts) sends the whole view on
// every change; a command reads it again at once too.
//
// pal holds one `player` per extension, so the one published is the first
// (the server puts the playing ones first); the view moves between all of
// them (`d`). A Spotify session names Spotify's own extension as the same
// playback (`same: ["ext:spotify"]`): that extension's item and Now row
// step aside while this one shows the song, and media drops its row.
//
// The view also shows a system player that media lists (`args.system`):
// the core's track and position, the lyrics from the server's lookup
// (`/api/v1/lyrics`), the transport through `media.control`.
import { hostname } from "node:os";
import { bar, colors, controls, errorMessage, media, settings, view as liveView, type Action, type BarCtx, type BarItem, type Ctx, type Effect, type Extension, type Item, type MediaPlayer, type PlayerState, type View } from "@zcag/pal";
import { tintFrom, type Tint } from "../shared/now-playing/color.ts";
import { currentLine, fromServer, type Lyrics } from "../shared/now-playing/lyrics.ts";
import { NOW_VIEW, clock, render as renderNow, type Can, type Layout, type NowState, type Profile, type Status } from "../shared/now-playing/view.ts";
import * as api from "./api.ts";
import { EXT, NotSetUp, Unreachable, configured, log, picture, type MediaSession, type PlayerView } from "./api.ts";
import * as live from "./live.ts";

const PALETTE = "now-playing", ITEM = "playing";
/** nf-md-music_note: one mark, whatever plays. */
const GLYPH = "\u{f0387}";
const TICK_MS = 1000;
/** How long the popover keeps ticking after it was shown or used. */
const TICK_WINDOW_MS = 5 * 60_000;
const SEEK_S = 10, VOLUME_STEP = 5;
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

/** A view from the server (the stream's, or a read's) as the state. */
function hold(v: PlayerView): Held {
  problem = undefined;
  held = { sessions: v.sessions ?? [], skew: Date.now() - Date.parse(v.now), at: Date.now() };
  void changed();
  return held;
}

/** The sessions, asked again unless the last answer is younger than `maxAge`. */
function read(maxAge = 0): Promise<Held | undefined> {
  if (held && Date.now() - held.at < maxAge) return Promise.resolve(held);
  reading ??= api.player()
    .then(hold)
    .catch((e) => { problem = statusOf(e); if (!(e instanceof NotSetUp)) log(`player: ${errorMessage(e)}`); if (e instanceof NotSetUp) held = undefined; void changed(); return held; })
    .finally(() => { reading = undefined; });
  return reading;
}

/** Milliseconds into the track now: from `at` on the server's clock while playing, held while paused, never past the end. */
function positionOf(s: MediaSession, skew = held?.skew ?? 0): number {
  const moved = s.playing ? Date.now() - skew - Date.parse(s.at) : 0;
  const p = s.positionMs + Math.max(0, moved);
  return s.track.durationMs ? Math.min(s.track.durationMs, p) : p;
}

const sessions = (): MediaSession[] => held?.sessions ?? [];
const artistOf = (s: MediaSession) => (s.track.artists ?? []).join(", ");
const isSpotify = (s: MediaSession) => s.source === "spotify" || s.player.toLowerCase() === "spotify";
const THIS_HOST = hostname().replace(/\.local$/i, "").toLowerCase();
/** The browsers a session on this machine (a tab a browser extension reports) also plays in, as the system's players see it. */
const BROWSERS = ["com.google.Chrome", "com.apple.Safari", "company.thebrowser.Browser", "com.brave.Browser", "com.microsoft.edgemac", "org.mozilla.firefox", "org.chromium.Chromium"];
const onAppleTv = (s: MediaSession) => s.deviceKind === "tv" && /apple\s*tv/i.test(s.device ?? "");
/**
 * What else shows this playback (`same`): Spotify's own extension for a
 * Spotify session, the Apple TV's for one playing there; on this machine,
 * the app it plays in too (Spotify's, else the browser), so media leaves
 * that system row to this item.
 */
function sameOf(s: MediaSession): string[] {
  const here = !!s.device && s.device.toLowerCase() === THIS_HOST;
  const tv = onAppleTv(s) ? ["ext:appletv"] : [];
  if (isSpotify(s)) return ["ext:spotify", ...tv, ...(here ? ["com.spotify.client"] : [])];
  return [...tv, ...(here ? BROWSERS : [])];
}

// ---- covers -----------------------------------------------------------------------

type Cover = { data?: string; tint?: Tint };
const coverNow = new Map<string, Cover>();
/** The cover's colour, as the server read it (`artColor`). */
function tintOfSession(s: MediaSession): Tint | undefined {
  const c = s.artColor ? colors.parse(s.artColor) : undefined;
  return c ? tintFrom(c) : undefined;
}
/** A session's cover as a data url, fetched once per picture with the token. */
async function warmCover(s: MediaSession | undefined) {
  if (s?.art && !coverNow.has(s.art)) coverNow.set(s.art, { data: await picture(s.art, ART_PX) });
  if (coverNow.size > 16) coverNow.delete(coverNow.keys().next().value!);
}
const coverOf = (s: MediaSession): Cover => ({ data: s.art ? coverNow.get(s.art)?.data : undefined, tint: tintOfSession(s) });

// ---- the player control (docs/design/controls.md) ---------------------------------

function playerState(s: MediaSession | undefined): PlayerState | null {
  if (!s) return null;
  return {
    device: s.device, app: s.player, state: s.playing ? "playing" : "paused", title: s.track.title, artist: artistOf(s) || undefined, album: s.track.album || undefined,
    artwork: coverOf(s).data, position: positionOf(s) / 1000, at: Date.now(), duration: s.track.durationMs ? s.track.durationMs / 1000 : undefined,
    palette: PALETTE, item: ITEM, now: true, ...(sameOf(s).length && { same: sameOf(s) }),
  };
}

let said: { sig: string; pos: number; at: number; playing: boolean } | undefined;
async function publish() {
  const lead = sessions()[0];
  await warmCover(lead);
  const s = playerState(lead);
  const sig = JSON.stringify(s && { ...s, position: undefined, at: undefined });
  if (said?.sig === sig && (!s || Math.abs(said.pos + (said.playing ? (s.at! - said.at) / 1000 : 0) - s.position!) < 2)) return;
  said = { sig, pos: s?.position ?? 0, at: s?.at ?? 0, playing: s?.state === "playing" };
  await controls.publish("player", s, EXT).catch((e) => log(`player: ${errorMessage(e)}`));
}

/** Something changed: the control, the strip and an open view hear it. */
async function changed() {
  await publish();
  drawBar().catch((e) => log(`bar: ${errorMessage(e)}`));
  if (viewPalette) void push();
}

/** One command on a session, refused when the player does not take it; the stream says what changed, and the state is read again at once too. */
async function command(s: MediaSession, c: api.MediaCommand): Promise<void> {
  if (!s.can.includes(c.op)) throw new Error(`${s.player} cannot ${c.op} from here`);
  await api.control(s.key, c);
  await read(0);
}

const lead = (): MediaSession => {
  const s = sessions()[0];
  if (!s) throw new Error("Nothing is playing");
  return s;
};
const controlHandlers = {
  play_pause: async () => { const s = lead(); await command(s, { op: s.playing ? "pause" : "play" }); },
  next: async () => command(lead(), { op: "next" }),
  previous: async () => command(lead(), { op: "previous" }),
  seek: async (seconds: number) => command(lead(), { op: "seek", positionMs: Math.max(0, Math.round(seconds * 1000)) }),
};

// ---- the view ---------------------------------------------------------------------

/** What the view shows: a session by key, or a system player media lists. */
type Target = { session?: string; system?: string };
let target: Target = {};

const STATUS_TEXT: Record<string, [string, string]> = {
  setup: ["Now playing is not set up", "Settings › Extensions › Now playing: the server's address and a token"],
  offline: ["The Now server is unreachable", "Check the network; Enter tries again"],
  old: ["This server has no Now playing", "Update the server; Enter tries again"],
  error: ["The Now server did not answer", "Enter tries again"],
  nothing: ["Nothing playing", "What plays on your devices shows here: Spotify, YouTube on the TV or in a browser, your phone"],
  gone: ["That player stopped", "Enter shows what plays now"],
};

const capsOf = (s: MediaSession): Can => {
  const has = (op: api.MediaOp) => s.can.includes(op);
  return { toggle: has(s.playing ? "pause" : "play"), next: has("next"), previous: has("previous"), seek: has("seek"), volume: has("volume"), shuffle: has("shuffle"), repeat: has("repeat"), like: false, queue: false, devices: false };
};

const REPEAT: Record<string, NowState["repeat"]> = { all: "context", one: "track" };
const lyricsOf = (s: MediaSession): Lyrics | null | undefined => (s.lyricsState === "looking" ? undefined : s.lyricsState === "none" ? null : fromServer(s.lyrics));

function profile(others: MediaSession[], open?: string, extra: Action[] = []): Profile {
  return {
    statusText: STATUS_TEXT,
    statusActions: (st) => [st.kind === "setup" ? { id: "settings", title: "Open the settings" } : st.kind === "gone" ? { id: "lead", title: "Show what plays now" } : { id: "retry", title: "Try again" }],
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
function picked(): { s?: MediaSession; all: MediaSession[]; gone: boolean } {
  const all = sessions();
  if (target.session) {
    const s = all.find((x) => x.key === target.session);
    return s ? { s, all, gone: false } : { all, gone: true };
  }
  return { s: all[0], all, gone: false };
}

function sessionState(s: MediaSession, layout: Layout): NowState {
  const c = coverOf(s);
  return {
    layout, playing: s.playing, position: Math.floor(positionOf(s) / 100) / 10, shuffle: !!s.shuffle, repeat: REPEAT[s.repeat ?? ""] ?? "off",
    track: { id: s.track.id ?? `${s.key}:${s.track.title}`, name: s.track.title, artist: artistOf(s), album: s.track.album ?? s.from?.name ?? "", duration: s.track.durationMs ?? 0 },
    device: s.device ? { name: s.device, volume: s.volume ?? null } : { name: s.player, volume: s.volume ?? null },
    lyrics: lyricsOf(s), cover: c.data, tint: c.tint, can: capsOf(s),
  };
}

// A system player (media's row): the core's track, the server's lyrics by title and artist.
type System = { p: MediaPlayer; at: number };
let system: System | undefined;
const systemLyrics = new Map<string, Promise<Lyrics | null | undefined>>();
const settledLyrics = new Map<string, Lyrics | null | undefined>();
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
      .then(fromServer, (e) => { log(`lyrics: ${errorMessage(e)}`); systemLyrics.delete(k); return undefined; });
    systemLyrics.set(k, l);
    if (systemLyrics.size > 32) systemLyrics.delete(systemLyrics.keys().next().value!);
  }
  return l;
}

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
async function nowView(layout: Layout, wait = FIRST_PAINT_MS): Promise<View> {
  if (target.system) {
    const st = await systemState(target.system, layout, wait);
    return renderNow(st, profile([], undefined, st.track ? [{ id: "players", title: "Every player" }] : []));
  }
  if (!held && !problem) await read(0);
  const { s, all, gone } = picked();
  const base: NowState = { layout, playing: false, position: 0, shuffle: false, repeat: "off" };
  if (!s) return renderNow({ ...base, status: gone ? { kind: "gone" } : problem ?? { kind: "nothing" } }, profile([]));
  if (s.art && !coverNow.has(s.art)) await Promise.race([warmCover(s), Bun.sleep(wait)]);
  return renderNow(sessionState(s, layout), profile(all.filter((o) => o.key !== s.key), s.track.link ? `Open in ${s.player}` : undefined));
}

/** The palette's `view`: a push from media names a system player, else a session, else the first. */
async function openView(ctx?: Ctx): Promise<View> {
  live.start();
  const a = (ctx?.args ?? {}) as Target;
  target = a.system ? { system: String(a.system) } : a.session ? { session: String(a.session) } : {};
  if (!a.system) await read(0);
  return nowView("wide");
}

const lrclibUrl = (name: string, artist: string) => `https://lrclib.net/search?${new URLSearchParams({ q: `${artist} ${name}` })}`;

/** One of the view's actions; answers the next tree, or a copy/open. */
async function act(action: string, layout: Layout): Promise<Effect> {
  const again = async () => ({ view: await nowView(layout, 400) });
  const fail = async (title: string, e: unknown): Promise<Effect> => ({ ...(await again()), toast: { title, message: errorMessage(e), style: "failure" } });
  switch (action) {
    case "retry": live.restart(); await read(0); return again();
    case "settings": return { open: "pal://settings/extensions?anchor=extensions:now:url" };
    case "lead": case "players": target = {}; await read(0); return again();
    case "next-player": {
      const all = sessions();
      const i = all.findIndex((x) => x.key === (target.session ?? all[0]?.key));
      if (all.length) target = { session: all[(i + 1) % all.length].key };
      return again();
    }
  }
  if (action.startsWith("use:")) { target = { session: action.slice(4) }; return again(); }
  if (target.system) return systemAct(target.system, action, again, fail);
  const { s } = picked();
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

// ---- live pushes: the open view, and the popover while it is up -------------------

let viewPalette: string | undefined;
let lastPushed: string | undefined;
let tick: ReturnType<typeof setInterval> | undefined;
let popoverUntil = 0;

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

function startTick() {
  tick ??= setInterval(() => {
    const popover = Date.now() <= popoverUntil;
    if (!popover && !viewPalette) { clearInterval(tick); tick = undefined; return; }
    if (popover) void drawBar();
    if (viewPalette) void push();
  }, TICK_MS);
}
const startPopover = () => { popoverUntil = Date.now() + TICK_WINDOW_MS; startTick(); };

liveView.onShown((ev) => {
  if (ev.palette && ev.id === NOW_VIEW) { viewPalette = ev.palette; lastPushed = undefined; startTick(); }
  else if (ev.bar === ITEM) startPopover();
}, EXT);
liveView.onHidden((ev) => {
  if (ev.palette && ev.id === NOW_VIEW && viewPalette === ev.palette) viewPalette = undefined;
  else if (ev.bar === ITEM) popoverUntil = 0;
}, EXT);

// ---- the bar item -----------------------------------------------------------------

let lineTimer: ReturnType<typeof setTimeout> | undefined;
/** The item's `lyrics` setting as the last render got it: the timer draws with no ctx at hand. */
let lyricsOn = true;

/**
 * The line playing on the strip while a session with synced lyrics plays,
 * else the track; a paused one is muted by the manifest's `paused` rule,
 * nothing at all is hidden. The popover is the compact view of that
 * session. A timer at the next line's time draws it again.
 */
async function barItem(): Promise<BarItem> {
  clearTimeout(lineTimer);
  lineTimer = undefined;
  const s = sessions()[0];
  const empty = { icon: GLYPH, tooltip: s ? `${artistOf(s)} - ${s.track.title}, paused` : "Nothing playing" };
  if (!s) return { hidden: true, empty, states: { playing: false, loaded: false } };
  const saved = target;
  target = { session: s.key };
  const menu = { view: await nowView("compact", 400) };
  target = saved;
  const track = `${s.track.title}${artistOf(s) ? ` · ${artistOf(s)}` : ""}`.slice(0, 64);
  const tooltip = `${artistOf(s)} - ${s.track.title} (${[s.player, s.device].filter(Boolean).join(" on ")})`;
  const scroll = s.can.includes("next") ? { scroll: { up: "next", down: "previous" } } : {};
  if (!s.playing) return { icon: GLYPH, title: track, tooltip: `${tooltip}, paused`, menu, empty, ...scroll, states: { playing: false, loaded: true } };
  const synced = lyricsOn ? lyricsOf(s)?.synced : undefined;
  const pos = positionOf(s) / 1000;
  const line = synced?.length ? currentLine(synced, pos) : undefined;
  const nextAt = synced?.find((x) => x.at > pos)?.at;
  if (nextAt !== undefined) lineTimer = setTimeout(() => void drawBar(), Math.max(0, (nextAt - pos) * 1000) + 20);
  return {
    icon: GLYPH, title: (line ?? track).slice(0, 64), tooltip, menu, empty, ...scroll, states: { playing: true, loaded: true },
    ...(nextAt !== undefined && { refresh: Math.max(1, Math.ceil(nextAt - pos)) }),
  };
}

async function drawBar() {
  try { await bar.update(ITEM, await barItem(), EXT); } catch (e) { log(`bar: ${errorMessage(e)}`); }
}

async function renderBar(ctx?: BarCtx): Promise<BarItem> {
  if (ctx?.settings) lyricsOn = ctx.settings.lyrics !== false;
  if (ctx?.reason === "wake" || ctx?.reason === "network") live.restart();
  live.start();
  if (!held) await read(0);
  return barItem();
}

/** The popover's actions run on the session the strip shows. */
async function barAction(action: string, ctx: BarCtx): Promise<Effect> {
  if (ctx.settings) lyricsOn = ctx.settings.lyrics !== false;
  startPopover();
  const saved = target;
  target = sessions()[0] ? { session: sessions()[0].key } : {};
  try {
    const r = await act(action, "compact");
    if (r.view) { const { view: _v, ...rest } = r; return { ...rest, keep: true }; }
    return r;
  } finally { target = saved; }
}

/** The root's Now row: the session on, playing or paused; Enter opens the view. */
async function suggest(): Promise<Item[]> {
  live.start();
  if (!held) await read(0);
  const s = sessions()[0];
  if (!s) return [];
  await warmCover(s);
  const d = s.track.durationMs ? ` / ${clock(s.track.durationMs / 1000)}` : "";
  const cover = coverOf(s).data;
  return [{
    id: "now", name: s.track.title, subtitle: [artistOf(s), [s.player, s.device].filter(Boolean).join(" on ")].filter(Boolean).join(" · "), icon: cover ? { image: cover } : GLYPH,
    accessories: [{ text: `${clock(positionOf(s) / 1000)}${d}` }, ...(s.playing ? [] : [{ tag: "paused", color: "amber" as const }])],
    actions: [{ id: "lyrics", title: "Show lyrics" }, ...(s.can.includes(s.playing ? "pause" : "play") ? [{ id: "toggle", title: s.playing ? "Pause" : "Play", shortcut: "cmd+enter" }] : []), ...(s.can.includes("next") ? [{ id: "next", title: "Next track", shortcut: "cmd+right" }] : [])],
  }];
}

// ---- start -----------------------------------------------------------------------

live.listen((v, error) => {
  if (v) hold(v);
  else if (error) { problem = statusOf(error); void changed(); }
});
settings.onChange(() => { held = undefined; problem = undefined; coverNow.clear(); api.forgetPictures(); live.restart(); void read(0); }, EXT);
live.start();

export default {
  palettes: {
    [PALETTE]: {
      title: "Now Playing",
      icon: GLYPH,
      view: (ctx) => openView(ctx),
      pick: async (id, action) => {
        if (id === "now" && (!action || action === "lyrics")) { target = {}; return { view: await nowView("wide") }; }
        return act(action ?? "toggle", "wide");
      },
      suggest,
    },
  },
  bar: {
    [ITEM]: {
      render: renderBar,
      onAction: barAction,
      onShown: async () => startPopover(),
    },
  },
  controls: { player: controlHandlers },
  dispose: () => { live.stop(); clearTimeout(lineTimer); clearInterval(tick); tick = undefined; viewPalette = undefined; },
} satisfies Extension;
