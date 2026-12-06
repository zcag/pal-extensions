// Lyrics from lrclib.net (free, no key): `/api/get` by track, artist,
// album and duration, then `/api/search` by track and artist with the
// closest duration when the exact lookup has nothing; LRC parsed into
// timed lines (shared/now-playing/lyrics.ts). With "Lyrics from" set to
// the Now server, its lookup is asked first (`useFirst`) and lrclib only when it
// has nothing or cannot be reached. One in-memory cache per track id and
// source, misses included, so a track asks once per run. `PAL_LRCLIB`
// points the tests at a mock.
import { parseLrc, type Lyrics } from "../shared/now-playing/lyrics.ts";

export const LRCLIB = (process.env.PAL_LRCLIB || "https://lrclib.net").replace(/\/+$/, "");
const REQUEST_MS = 8000;
/** A search hit counts when its duration is within this many seconds of the track's. */
const DURATION_SLACK = 3;
const CACHE_MAX = 100;
/** Sent as lrclib asks of clients (their docs: name the app). */
const UA = "pal-spotify (https://github.com/zcag/pal)";

export type TrackKey = { id: string; name: string; artist: string; album: string; /** Seconds. */ duration: number };
type Hit = { id: number; trackName: string; artistName: string; albumName: string; duration: number; instrumental: boolean; plainLyrics: string | null; syncedLyrics: string | null };

const toLyrics = (h: Hit): Lyrics => ({
  id: h.id,
  instrumental: !!h.instrumental,
  synced: h.syncedLyrics ? parseLrc(h.syncedLyrics) : undefined,
  plain: h.plainLyrics?.trim() || undefined,
});

async function get(path: string, query: Record<string, string>): Promise<any> {
  const res = await fetch(`${LRCLIB}${path}?${new URLSearchParams(query)}`, { headers: { "user-agent": UA, "lrclib-client": UA }, signal: AbortSignal.timeout(REQUEST_MS) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`lrclib ${res.status}`);
  return res.json();
}

/** The exact lookup, then the closest search hit that has lyrics; null when lrclib has nothing. */
export async function fetchLyrics(k: Omit<TrackKey, "id">): Promise<Lyrics | null> {
  const exact = (await get("/api/get", { track_name: k.name, artist_name: k.artist, album_name: k.album, duration: String(Math.round(k.duration)) })) as Hit | null;
  if (exact) return toLyrics(exact);
  const hits = ((await get("/api/search", { track_name: k.name, artist_name: k.artist })) ?? []) as Hit[];
  const near = hits
    .filter((h) => (h.syncedLyrics || h.plainLyrics) && Math.abs(h.duration - k.duration) <= DURATION_SLACK)
    .sort((a, b) => Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics) || Math.abs(a.duration - k.duration) - Math.abs(b.duration - k.duration));
  return near.length ? toLyrics(near[0]) : null;
}

const cache = new Map<string, Lyrics | null>();
const inflight = new Map<string, Promise<Lyrics | null>>();
/** A failed lookup (lrclib down, a 503 on search) is not asked again for this long; every key would otherwise ask twice. */
const FAIL_TTL_MS = 30_000;
const failed = new Map<string, { at: number; error: Error }>();

/** A source asked before lrclib: its lyrics, or null when it has none (lrclib is asked then); a throw falls back to lrclib too. */
export type First = { name: string; find: (k: Omit<TrackKey, "id">) => Promise<Lyrics | null> };
let first: () => First | undefined = () => undefined;
/** What is asked before lrclib, read on every lookup (the "Lyrics from" setting); the cache is per source, so switching asks again. */
export const useFirst = (f: () => First | undefined) => { first = f; };
const keyOf = (id: string, f = first()) => (f ? `${f.name}:${id}` : id);

/** `first`'s lyrics, else lrclib's. */
async function find(k: TrackKey, f: First | undefined): Promise<Lyrics | null> {
  if (f) {
    const l = await f.find(k).catch(() => null);
    if (l) return l;
  }
  return fetchLyrics(k);
}

/** The lyrics for a track, asked once per run; a lookup that fails (lrclib down) is retried after `FAIL_TTL_MS`, not remembered as a miss. */
export function lyricsFor(k: TrackKey): Promise<Lyrics | null> {
  const src = first();
  const key = keyOf(k.id, src);
  if (cache.has(key)) return Promise.resolve(cache.get(key)!);
  const f = failed.get(key);
  if (f && Date.now() - f.at < FAIL_TTL_MS) return Promise.reject(f.error);
  let p = inflight.get(key);
  if (!p) {
    p = find(k, src)
      .then((l) => { remember(key, l); failed.delete(key); return l; })
      .catch((e) => { failed.set(key, { at: Date.now(), error: e instanceof Error ? e : new Error(String(e)) }); throw e; })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

/** What is known without asking: the lyrics, null for a known miss, undefined when never asked. */
export const cachedLyrics = (id: string): Lyrics | null | undefined => cache.get(keyOf(id));

function remember(id: string, l: Lyrics | null) {
  cache.set(id, l);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
}

/** lrclib's own search page for a track, for the "No lyrics" row. */
export const searchUrl = (k: { name: string; artist: string }) => `${LRCLIB}/search?${new URLSearchParams({ q: `${k.artist} ${k.name}` })}`;
