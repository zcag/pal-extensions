// The Now Playing / lyrics view as a render tree (`View` in `@zcag/pal`),
// pure (the fixtures render made-up states with this same function), shared
// by Spotify and the Now server. Two layouts, `wide` for the panel (the cover at the
// left, the lyrics beside it, three lines either side of the one playing)
// and `compact` for the bar popover (420 wide, `ctx.compact`: the cover
// top-left with the titles beside it, a slim progress bar, the line
// playing large with one before and two after, in a block of fixed height,
// then the transport as keycap hints and a row for like, device and
// queue). The lyrics are a window of lines around the one playing, each
// keyed by its index and carrying `move`, so when the song advances the
// lines slide up, the top one fades out and a new one slides in at the
// bottom; the current line is the panel's text colour at the largest size,
// the previous ones muted, the coming ones faint. Unsynced lyrics scroll in
// proportion to the position; no lyrics is one line and, when the profile
// offers it, a "Search on lrclib" action. The track's name leads as the
// view's headline in both layouts. The cover's dominant colour picks the
// tag colour of the progress bar; the badges stay grey so a red cover never
// reads as an alarm. The compact layout ends with the queue's next two
// tracks as small rows (`queue`, left out while unknown), a click on one
// skipping to it.
//
// What differs per extension is its `Profile` (the status texts and their
// Enter, what no lyrics says, the Open title) and the state's `can`: a
// player that cannot like, queue, pick a device, seek or set the volume
// leaves those keys and hints out. Without `can` everything is offered
// (Spotify).
import { POPOVER_W, column, keyHint, keycap, row, text, type Action, type TagColor, type View, type ViewNode } from "@zcag/pal";
import type { Tint } from "./color.ts";
import { lineAt, type Lyrics } from "./lyrics.ts";

export type Layout = "wide" | "compact";
export type Track = { id: string; name: string; artist: string; album: string; /** Milliseconds. */ duration: number };
export type Status = { kind: string; message?: string };
/** What the player takes; a missing key is offered. */
export type Can = Partial<Record<"toggle" | "next" | "previous" | "seek" | "volume" | "like" | "shuffle" | "repeat" | "queue" | "devices", boolean>>;
export type NowState = {
  layout: Layout;
  track?: Track;
  playing: boolean;
  /** Seconds into the track. */
  position: number;
  shuffle: boolean;
  repeat: "off" | "track" | "context";
  liked?: boolean;
  device?: { name: string; volume: number | null };
  /** The lyrics; null when none were found; undefined while unknown. */
  lyrics?: Lyrics | null;
  /** The cover as a data url the `image` node may show. */
  cover?: string;
  tint?: Tint;
  status?: Status;
  /** The TV "Play on" moves the playback to, when it is not already there. */
  tv?: string;
  /** The queue's next tracks (compact: the first two are drawn); `cover` a data url; undefined while unknown, so nothing is drawn. */
  queue?: QueueTrack[];
  can?: Can;
};
export type QueueTrack = { id: string; name: string; artist: string; cover?: string };

/** What one extension's view says that another's does not. */
export type Profile = {
  /** Per status kind: the title and the line under it. */
  statusText: Record<string, [string, string]>;
  /** The status's Enter, then the rest of its actions. */
  statusActions: (s: Status) => Action[];
  /** What a track without lyrics says. */
  missing: string;
  /** Offer lrclib's search (`f`) on a track without lyrics. */
  lrclib: boolean;
  /** The Open action's title (`cmd+o`); none when it has nowhere to go. */
  open?: string;
  /** Actions of its own, after the transport. */
  extra?: Action[];
};

/** The lyrics view's `View.id`, whichever palette shows it: its `view/shown` starts the live pushes. */
export const NOW_VIEW = "now";
/** Queue rows in the compact layout: next and then. */
export const QUEUE_ROWS = 2;
const QUEUE_LABELS = ["next", "then"];

/** The cover's side and the left column's width (wide); the header cover (compact). */
export const COVER = 200, COVER_SM = 64;
/** Lines around the current one: before and after (wide), one before and two after (compact). */
export const AROUND_WIDE = 3, BEFORE_COMPACT = 1, AFTER_COMPACT = 2;
/** A line's least height, so the column holds still while lines come and go; the current line is taller. */
const LINE_H = 30, LINE_H_SM = 24, LINE_H_SM_CUR = 32;
/** The compact lyrics' fixed height: its lines plus room for the line playing to wrap once, so the popover keeps its size as lines come and go. */
const LYRICS_H_SM = LINE_H_SM_CUR + (BEFORE_COMPACT + AFTER_COMPACT) * LINE_H_SM + 16;
const TIMES_W = 36;

const can = (st: NowState, what: keyof Can) => st.can?.[what] !== false;

/** `4:05`, `1:06:03`. */
export const clock = (s: number): string => {
  const t = Math.max(0, Math.floor(s));
  const [h, m, sec] = [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60];
  return (h ? [h, String(m).padStart(2, "0")] : [m]).concat(String(sec).padStart(2, "0")).join(":");
};

/** The tag colour the tint gives, else the accent (no colour on the node). */
const tag = (st: NowState): TagColor | undefined => (st.tint && st.tint.chroma >= 0.12 ? st.tint.tag : undefined);

/**
 * The lines to draw at `position`: the window of `around` before and
 * after the current index (`lineAt`), padded so the current line keeps
 * its place. Before the first line a note stands in; a pause line (empty
 * text) draws the note too.
 */
export function window(lines: { at: number; text: string }[], position: number, before: number, after = before): { index: number; key: string; text: string; role: "before" | "current" | "after" }[] {
  const cur = lineAt(lines, position);
  const out: { index: number; key: string; text: string; role: "before" | "current" | "after" }[] = [];
  for (let i = cur - before; i <= cur + after; i++) {
    const role = i < cur ? "before" : i === cur ? "current" : "after";
    if (i < -1 || i >= lines.length) { out.push({ index: i, key: i < 0 ? `pre${-i}` : `post${i}`, text: "", role }); continue; }
    const t = i < 0 ? "♪" : lines[i].text || "♪";
    out.push({ index: i, key: i < 0 ? "intro" : `l${i}`, text: t, role });
  }
  return out;
}

function lyricLine(l: ReturnType<typeof window>[number], compact: boolean): ViewNode {
  const size = l.role === "current" ? "xl" : compact ? "md" : "lg";
  const color = l.role === "before" ? "muted" : l.role === "after" ? "faint" : undefined;
  return {
    type: "stack", key: l.key, direction: "row", align: "center", minHeight: compact ? (l.role === "current" ? LINE_H_SM_CUR : LINE_H_SM) : LINE_H,
    transition: { move: true, enter: l.role === "after" ? "slide-up" : "fade", exit: "fade" },
    children: l.text ? [text(l.text, { size, weight: l.role === "current" ? "semibold" : "regular", color })] : [],
  };
}

/** The unsynced text as a window that scrolls with the position: the line the position's share of the song lands on, and its neighbours. */
function plainWindow(plain: string, position: number, duration: number, before: number, after = before): ViewNode[] {
  const lines = plain.split(/\r?\n/);
  const at = duration > 0 ? Math.min(lines.length - 1, Math.floor((position / duration) * lines.length)) : 0;
  const out: ViewNode[] = [];
  for (let i = at - before; i <= at + after; i++) {
    const inside = i >= 0 && i < lines.length;
    out.push({ type: "stack", key: inside ? `p${i}` : `pad${i}`, direction: "row", align: "center", minHeight: LINE_H, transition: { move: true, enter: "fade", exit: "fade" }, children: inside && lines[i].trim() ? [text(lines[i], { size: "lg", color: i === at ? undefined : "muted" })] : [] });
  }
  return out;
}

function lyricsColumn(st: NowState, p: Profile): ViewNode {
  const compact = st.layout === "compact";
  const [before, after] = compact ? [BEFORE_COMPACT, AFTER_COMPACT] : [AROUND_WIDE, AROUND_WIDE];
  const l = st.lyrics;
  const wrap = (children: ViewNode[], key: string) => column(children, { key: `lyrics-${key}`, gap: compact ? 0 : 2, grow: true, justify: "center", align: "start", ...(compact && { height: LYRICS_H_SM }), transition: { enter: "fade" } });
  if (!st.track) return wrap([], "none");
  if (l === undefined) return wrap([text("Looking for lyrics", { style: "muted", size: "sm" })], "loading");
  if (l === null) return wrap([text(p.missing, { size: "lg", color: "muted" }), ...(p.lrclib ? [row(keyHint("f", "search lrclib for this track"), { gap: 1 })] : [])], "missing");
  if (l.instrumental && !l.synced?.length && !l.plain) return wrap([text("Instrumental", { size: "lg", color: "muted" })], "instrumental");
  if (l.synced?.length) return wrap(window(l.synced, st.position, before, after).map((x) => lyricLine(x, compact)), "synced");
  if (l.plain) return wrap([...plainWindow(l.plain, st.position, st.track.duration / 1000, before, after), row([text("Unsynced lyrics, scrolled with the position", { style: "muted", size: "xs" })], { key: "unsynced-note", minHeight: 16 })], "plain");
  return wrap([text("No lyrics", { size: "lg", color: "muted" })], "empty");
}

function coverNode(st: NowState, side: number): ViewNode {
  const key = `cover-${st.track?.id ?? "none"}`;
  if (st.cover) return { type: "image", key, src: st.cover, width: side, height: side, mask: "rounded", alt: st.track?.album, transition: { enter: "fade" } };
  return { type: "tile", key, width: side, height: side, text: "♪", color: tag(st) ?? "neutral", fill: "soft", transition: { enter: "fade" } };
}

function progressRow(st: NowState, width: number): ViewNode {
  const d = (st.track?.duration ?? 0) / 1000;
  return row(
    [text(clock(st.position), { style: "mono", size: "xs", width: TIMES_W }), { type: "progress", key: "progress", value: d > 0 ? Math.min(1, st.position / d) : 0, width: width - 2 * TIMES_W - 16, color: tag(st) }, text(clock(d), { style: "mono", size: "xs", width: TIMES_W, align: "end" })],
    { key: "progress-row", gap: 2 },
  );
}

function badges(st: NowState): ViewNode {
  const kids: ViewNode[] = [];
  if (!st.playing) kids.push({ type: "badge", key: "paused", text: "paused", color: "amber" });
  if (st.shuffle) kids.push({ type: "badge", key: "shuffle", text: "shuffle", color: "grey" });
  if (st.repeat !== "off") kids.push({ type: "badge", key: `repeat-${st.repeat}`, text: st.repeat === "track" ? "repeat one" : "repeat", color: "grey" });
  if (st.liked) kids.push({ type: "badge", key: "liked", text: "liked", color: "red" });
  if (st.device) kids.push({ type: "badge", key: "device", text: st.device.volume != null ? `${st.device.name} ${st.device.volume}%` : st.device.name, color: "grey" });
  return row(kids, { key: "badges", gap: 1, minHeight: 20 });
}

function hints(st: NowState): ViewNode {
  const items = [
    ...(can(st, "toggle") ? keyHint(["space"], st.playing ? "pause" : "play") : []),
    ...(can(st, "seek") ? keyHint(["left", "right"], "seek 10 s") : []),
    ...(can(st, "volume") ? keyHint(["up", "down"], "volume") : []),
    ...(can(st, "like") ? keyHint(["l"], "like") : []),
    ...(can(st, "shuffle") ? keyHint(["s"], "shuffle") : []),
    ...(can(st, "repeat") ? keyHint(["r"], "repeat") : []),
    ...(can(st, "queue") ? keyHint(["q"], "queue") : []),
    ...(can(st, "devices") ? keyHint(["d"], "devices") : []),
  ];
  return row(items, { key: "hints", gap: 1, minHeight: 20 });
}

/** Compact: the transport as keycap hints, one row. */
function transport(st: NowState): ViewNode {
  const skip = can(st, "next") || can(st, "previous");
  return row([
    ...(can(st, "toggle") ? keyHint(["space"], st.playing ? "pause" : "play") : []),
    ...(skip ? keyHint(["cmd+left", "cmd+right"], "track") : []),
    ...(can(st, "seek") ? keyHint(["left", "right"], "seek") : []),
    ...(can(st, "volume") ? keyHint(["up", "down"], "volume") : []),
  ], { key: "transport", gap: 1, minHeight: 22 });
}

/** Compact: like, the device and the queue on one row, each with its key, plus the state badges when on. */
function stateRow(st: NowState): ViewNode {
  const deviceText = st.device ? (st.device.volume != null ? `${st.device.name} ${st.device.volume}%` : st.device.name) : "devices";
  const kids: ViewNode[] = [
    ...(can(st, "like") ? [keycap("l"), text(st.liked ? "♥ liked" : "♡ like", { size: "xs", color: st.liked ? "red" : "muted", key: `like-${!!st.liked}`, transition: { enter: "fade", exit: "none" } })] : []),
    ...(can(st, "devices") ? [keycap("d"), text(deviceText, { size: "xs", color: "muted", key: "device-text" })] : st.device ? [text(deviceText, { size: "xs", color: "muted", key: "device-text" })] : []),
    ...(can(st, "queue") ? [keycap("q"), text("queue", { size: "xs", color: "muted" })] : []),
  ];
  if (!st.playing) kids.push({ type: "badge", key: "paused", text: "paused", color: "amber" });
  if (st.shuffle) kids.push({ type: "badge", key: "shuffle", text: "shuffle", color: "grey" });
  if (st.repeat !== "off") kids.push({ type: "badge", key: `repeat-${st.repeat}`, text: st.repeat === "track" ? "repeat one" : "repeat", color: "grey" });
  return row(kids, { key: "state", gap: 1, minHeight: 22 });
}

/** Compact: the next two of the queue as small rows (a thumb, the name and the artist), each a click away from being skipped to; nothing while the queue is unknown. */
function queueRows(st: NowState): ViewNode[] {
  if (!st.queue?.length) return [];
  const w = POPOVER_W - 36 - 28 - 2 * 8;
  return [{ type: "divider", key: "queue-line", transition: { enter: "fade" } }, ...st.queue.slice(0, QUEUE_ROWS).map((q, i): ViewNode => row(
    [
      text(QUEUE_LABELS[i] ?? "", { style: "muted", size: "xs", width: 36 }),
      q.cover ? { type: "image", key: `qc-${q.id}`, src: q.cover, width: 28, height: 28, mask: "rounded", alt: q.name } : { type: "tile", key: `qt-${q.id}`, width: 28, height: 28, text: "♪", color: "neutral", fill: "soft" },
      column([text(q.name, { size: "sm", weight: "medium", width: w }), text(q.artist, { style: "muted", size: "xs", width: w })], { gap: 0 }),
    ],
    { key: `queue-${i}-${q.id}`, gap: 2, minHeight: 30, action: `skip:${i}`, transition: { enter: "fade" } },
  ))];
}

function statusTree(st: NowState, p: Profile): ViewNode {
  const [title, sub] = p.statusText[st.status!.kind] ?? [st.status!.kind, ""];
  return column(
    [
      { type: "tile", key: "status-tile", width: 56, height: 56, text: "♪", color: "neutral", fill: "soft" },
      text(title, { style: "title", size: "lg", key: `status-${st.status!.kind}`, transition: { enter: "fade" } }),
      text(st.status!.message ?? sub, { style: "muted", size: "sm", align: "center" }),
    ],
    { key: "status", padding: 6, gap: 2, align: "center", justify: "center", grow: true },
  );
}

/** Every action the view answers to; the first listed is Enter. */
export function actions(st: NowState, p: Profile): Action[] {
  if (st.status) return p.statusActions(st.status);
  const repeat: Action = { id: "repeat", title: st.repeat === "off" ? "Repeat all" : st.repeat === "context" ? "Repeat one" : "Repeat off", shortcut: "r" };
  const acts: Action[] = [
    ...(can(st, "toggle") ? [{ id: "toggle", title: st.playing ? "Pause" : "Play", shortcut: "space" }] : []),
    ...(can(st, "next") ? [{ id: "next", title: "Next track", shortcut: "cmd+right" }] : []),
    ...(can(st, "previous") ? [{ id: "previous", title: "Previous track", shortcut: "cmd+left" }] : []),
    ...(can(st, "seek") ? [{ id: "forward", title: "Seek forward 10 s", shortcut: "right" }, { id: "back", title: "Seek back 10 s", shortcut: "left" }] : []),
    ...(can(st, "volume") ? [{ id: "vol-up", title: "Volume up", shortcut: "up" }, { id: "vol-down", title: "Volume down", shortcut: "down" }] : []),
    ...(can(st, "like") ? [{ id: "like", title: st.liked ? "Unlike" : "Like", shortcut: "l" }] : []),
    ...(can(st, "shuffle") ? [{ id: "shuffle", title: st.shuffle ? "Shuffle off" : "Shuffle on", shortcut: "s" }] : []),
    ...(can(st, "repeat") ? [repeat] : []),
    ...(can(st, "queue") ? [{ id: "queue", title: "Queue", shortcut: "q" }] : []),
    ...(can(st, "devices") ? [{ id: "devices", title: "Devices", shortcut: "d" }] : []),
    ...(st.tv ? [{ id: "tv", title: `Play on ${st.tv}`, shortcut: "t" }] : []),
    ...(p.extra ?? []),
    { id: "copy", title: st.lyrics?.synced?.length ? "Copy current line" : "Copy track", shortcut: "cmd+c" },
    ...(p.open ? [{ id: "open", title: p.open, shortcut: "cmd+o" }] : []),
  ];
  if (st.lyrics === null && p.lrclib) acts.push({ id: "lrclib", title: "Search on lrclib", shortcut: "f" });
  // Compact: the queue rows skip on a click; hidden, since the rows themselves are the control.
  if (st.layout === "compact") st.queue?.slice(0, QUEUE_ROWS).forEach((q, i) => acts.push({ id: `skip:${i}`, title: `Skip to ${q.name}`, hidden: true }));
  return acts;
}

export function render(st: NowState, p: Profile): View {
  const compact = st.layout === "compact";
  let tree: ViewNode;
  if (st.status || !st.track) tree = statusTree({ ...st, status: st.status ?? { kind: "nothing" } }, p);
  else if (compact) {
    const t = st.track;
    const tw = POPOVER_W - COVER_SM - 12;
    tree = column(
      [
        row([coverNode(st, COVER_SM), column([text(t.name, { style: "headline", key: `t-${t.id}`, width: tw, transition: { enter: "fade" } }), text(t.artist, { style: "muted", size: "sm", width: tw }), text(t.album, { size: "xs", color: "faint", width: tw })], { key: "titles", gap: 0, grow: true })], { key: "head", gap: 3, align: "center" }),
        progressRow(st, POPOVER_W),
        lyricsColumn(st, p),
        transport(st),
        stateRow(st),
        ...queueRows(st),
      ],
      { key: "compact", padding: 3, gap: 2 },
    );
  } else {
    const t = st.track;
    const side = column(
      [
        coverNode(st, COVER),
        text(t.name, { style: "headline", key: `t-${t.id}`, width: COVER, transition: { enter: "fade" } }),
        text(t.artist, { style: "muted", size: "md", width: COVER }),
        text(t.album, { size: "xs", color: "faint", width: COVER }),
        progressRow(st, COVER),
        badges(st),
      ],
      { key: "side", gap: 1, align: "stretch" },
    );
    tree = column(
      [row([side, lyricsColumn(st, p)], { key: "main", gap: 6, align: "stretch", grow: true }), hints(st)],
      { key: "wide", padding: 3, gap: 2, grow: true },
    );
  }
  const title = st.track ? `${st.track.name} · ${st.track.artist}` : "Now Playing";
  return { tree, actions: actions(st, p), title: title.length > 72 ? `${title.slice(0, 71)}…` : title, id: NOW_VIEW, keys: "actions" };
}
