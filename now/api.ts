// A Now server's player API, Wisp's Now playing today (its docs/MEDIA.md,
// "The Now API"), at the same paths once Now playing is a service of its
// own: the sessions with their lyrics (`/api/v1/player`, and
// `/api/v1/player/live` streaming the same view whole on every change), a
// command to one session (`/player/control`), a session's cover
// (`/player/art/<id>?size=N`, fetched with the token into a data url, since
// a view draws `data:` pictures only), and the lyrics lookup for a track
// the server does not play (`/api/v1/lyrics`). Nothing here knows any other
// part of the server.
import { getCACertificates, rootCertificates } from "node:tls";
import { settings } from "@zcag/pal";
import type { WispLyrics } from "../shared/now-playing/lyrics.ts";

export const EXT = "now";
export type Conf = { url?: string; token?: string };
export const conf = (): Conf => settings.get<Conf>(EXT);
export const log = (msg: string) => console.error(`[now] ${msg}`);

const HTTP_MS = 10_000;

export const base = () => (conf().url ?? "").trim().replace(/\/+$/, "");
const token = () => (conf().token ?? "").trim();
export const configured = () => !!base() && !!token();

/** No server or no token in the settings. */
export class NotSetUp extends Error { constructor() { super("Set the Now server and its token under Settings › Extensions › Now playing"); } }
/** The server could not be reached. */
export class Unreachable extends Error { constructor(readonly url: string, detail: string) { super(`The Now server is unreachable at ${url}: ${detail}`); } }
/** The server refused: `status` and its message. */
export class ApiError extends Error { constructor(readonly status: number, message: string) { super(message); } }

// ---- wire shapes (fields may be added, so everything unknown is ignored) ----

export type MediaOp = "play" | "pause" | "next" | "previous" | "seek" | "volume" | "shuffle" | "repeat";
export type MediaTrack = { id?: string; kind?: string; title: string; artists?: string[]; album?: string; durationMs?: number; link?: string };
/** One player on one device: `key` names it to `control`; the position is `positionMs` at `at`, on the server's clock; `channel` is where it comes from (`spotify`, `player`, ...). */
export type MediaSession = {
  key: string; id: string; accountId: number; channel?: string; player: string; device?: string; deviceKind?: string; track: MediaTrack; playing: boolean;
  positionMs: number; at: string; volume?: number; shuffle?: boolean; repeat?: string;
  from?: { kind: string; name?: string; link?: string }; can: MediaOp[]; art?: string; artColor?: string;
  lyrics?: WispLyrics; lyricsState: "found" | "none" | "looking" | string;
};
export type PlayerView = { sessions: MediaSession[]; now: string };
export type MediaCommand = { op: MediaOp; positionMs?: number; volume?: number; shuffle?: boolean; repeat?: string };

let trusted: string[] | undefined;
/** Bun's roots and the ones this machine trusts, so a server behind a private CA (Caddy's `tls internal`) answers as in a browser. */
const tls = () => ({ ca: (trusted ??= [...rootCertificates, ...(() => { try { return getCACertificates("system"); } catch { return []; } })()]) });

type Params = Record<string, string | number | undefined>;

/** One call; `path` is under the server's address (`/api/v1/...`). */
export async function call(path: string, init: { method?: string; params?: Params; body?: unknown; signal?: AbortSignal; accept?: string } = {}): Promise<Response> {
  if (!configured()) throw new NotSetUp();
  const url = new URL(`${base()}${path}`);
  for (const [k, v] of Object.entries(init.params ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  let r: Response;
  try {
    r = await fetch(url, {
      method: init.method ?? "GET", tls: tls(), signal: init.signal ?? AbortSignal.timeout(HTTP_MS),
      headers: { authorization: `Bearer ${token()}`, accept: init.accept ?? "application/json", ...(init.body !== undefined && { "content-type": "application/json" }) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    } as RequestInit);
  } catch (e) {
    if (init.signal?.aborted) throw e;
    throw new Unreachable(base(), e instanceof Error ? e.message : String(e));
  }
  if (!r.ok) {
    const text = await r.text().catch(() => "");
    let msg = text;
    try { msg = (JSON.parse(text) as { error?: string }).error ?? text; } catch { /* plain text */ }
    throw new ApiError(r.status, msg.trim() || `${r.status} ${r.statusText}`);
  }
  return r;
}

export const player = async () => (await call("/api/v1/player")).json() as Promise<PlayerView>;
export const control = async (session: string, c: MediaCommand) => { await call("/api/v1/player/control", { method: "POST", body: { session, ...c } }); };
/** The live view as server-sent events, read by live.ts. */
export const live = (signal: AbortSignal) => call("/api/v1/player/live", { signal, accept: "text/event-stream" });
export const lyrics = async (q: { title: string; artist?: string; album?: string; durationMs?: number }) =>
  ((await (await call("/api/v1/lyrics", { params: { title: q.title, artist: q.artist, album: q.album, durationMs: q.durationMs && Math.round(q.durationMs) } })).json()) as { lyrics: WispLyrics | null }).lyrics;

/** A cover path (a session's `art`) as a data url at `px`, fetched once per path and size; undefined for a miss or not a picture. */
const pictures = new Map<string, Promise<string | undefined>>();
export function picture(path: string | undefined, px: number): Promise<string | undefined> {
  if (!path) return Promise.resolve(undefined);
  const key = `${path}@${px}`;
  let p = pictures.get(key);
  if (!p) {
    p = call(path, { params: { size: px }, accept: "image/*" })
      .then(async (r) => {
        const type = r.headers.get("content-type")?.split(";")[0].trim() ?? "";
        return type.startsWith("image/") ? `data:${type};base64,${Buffer.from(await r.arrayBuffer()).toString("base64")}` : undefined;
      })
      .catch((e) => { pictures.delete(key); log(`picture: ${e instanceof Error ? e.message : e}`); return undefined; });
    pictures.set(key, p);
    if (pictures.size > 32) pictures.delete(pictures.keys().next().value!);
  }
  return p;
}
export const forgetPictures = () => pictures.clear();
