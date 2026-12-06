// Timed lyrics, whoever found them: LRC parsed into lines, the line
// playing at a position (the last one whose time has come), the Now server's shape
// turned into the view's, and the shapes the Now Playing view (view.ts)
// draws. Spotify fills them from lrclib (spotify/lyrics.ts) or from the Now server;
// the Now server from its own lookup.
export type Line = { /** Seconds. */ at: number; text: string };
export type Lyrics = { synced?: Line[]; plain?: string; instrumental?: boolean; /** lrclib's record id, for the link. */ id?: number };

const TIME = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

/**
 * LRC to lines, by time: `[mm:ss.xx]` (or `.xxx`, or `:xx`) tags, several
 * on one line for a repeated lyric, id tags (`[ar:...]`) and blank lines
 * dropped. An empty text after a tag is kept as a pause line (lrclib
 * writes them between verses).
 */
export function parseLrc(text: string): Line[] {
  const out: Line[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const tags = [...raw.matchAll(TIME)];
    if (!tags.length) continue;
    const body = raw.slice(tags[tags.length - 1].index! + tags[tags.length - 1][0].length).trim();
    for (const t of tags) {
      const frac = t[3] ? Number(t[3]) / 10 ** t[3].length : 0;
      out.push({ at: Number(t[1]) * 60 + Number(t[2]) + frac, text: body });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** The index of the line playing at `t` seconds: the last with `at <= t`; -1 before the first. */
export function lineAt(lines: Line[], t: number): number {
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].at <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** The lyric line to show at `t`: none before the first line and none once a pause line is on. */
export const currentLine = (lines: Line[], t: number): string | undefined => {
  const i = lineAt(lines, t);
  return i < 0 ? undefined : lines[i].text || undefined;
};

/** A Now server's lyrics (lirik: `/api/v1/player`, `/api/v1/lyrics`): lines in ms, synced, or plain with every `at` 0. */
export type ServerLyrics = { synced: boolean; instrumental?: boolean; lines?: { at: number; text: string }[]; source?: string };

/** the Now server's shape as the view's: synced lines in seconds, else the plain text; null when there is nothing to show. */
export function fromServer(l: ServerLyrics | null | undefined): Lyrics | null {
  if (!l) return null;
  const lines = l.lines ?? [];
  if (l.synced && lines.length) return { synced: lines.map((x) => ({ at: x.at / 1000, text: x.text })), instrumental: !!l.instrumental };
  if (lines.length) return { plain: lines.map((x) => x.text).join("\n"), instrumental: !!l.instrumental };
  return l.instrumental ? { instrumental: true } : null;
}
