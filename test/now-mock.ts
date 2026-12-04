// A Bun mock of a Now server's player API (Wisp's Now API) for now.test.ts
// and the screenshot fixture: two sessions (a Spotify account's phone, its
// lyrics still looked for, and a web player with synced lyrics and a
// cover), the controls (play and pause change the session), the lyrics
// lookup by title, the cover, and `/api/v1/player/live`, which sends the
// view on connect and again on `changed()`. A token other than `inbx_test`
// is a 401. The songs and their words are invented.
import { now } from "../.pal/sdk/src/clock.ts";
import type { MediaSession } from "../now/api.ts";
import type { WispLyrics } from "../shared/now-playing/lyrics.ts";

export const TOKEN = "inbx_test";
export const ART = "/api/v1/player/art/9f2c";
/** An abstract cover: a warm field with soft discs. */
const COVER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#2a1a3d"/><circle cx="22" cy="40" r="20" fill="#e8663a" opacity="0.85"/><circle cx="44" cy="22" r="14" fill="#f5b74a" opacity="0.85"/><circle cx="12" cy="14" r="9" fill="#c2405e" opacity="0.85"/></svg>`;
export const LRC_LINES = [{ at: 12_400, text: "Harbour lights on the water" }, { at: 18_900, text: "Counting boats that never came" }, { at: 25_300, text: "You said the tide would carry us" }, { at: 31_800, text: "Somewhere past the salt and static" }, { at: 38_200, text: "So I wait where the gulls are" }, { at: 44_600, text: "With a coat that smells of rain" }, { at: 51_100, text: "And the radio keeps playing" }, { at: 57_500, text: "Someone else's song again" }, { at: 64_000, text: "Harbour lights, harbour lights" }];
/** The web player first, then Spotify's phone, as the server orders them when both play. */
export const sessions = (at: number): MediaSession[] => [
  { key: "7:tab", id: "tab", accountId: 7, channel: "player", player: "Web player", device: "Desk", deviceKind: "computer", playing: true, positionMs: 47_200, at: new Date(at).toISOString(), can: ["play", "pause", "next", "previous"], volume: 40, repeat: "all",
    track: { id: "h1", title: "Harbour Lights", artists: ["The Low Tide"], album: "Salt & Static", durationMs: 254_000, link: "https://radio.example/h1" }, art: ART, artColor: "#e8663a",
    lyrics: { synced: true, lines: LRC_LINES, source: "lrclib" }, lyricsState: "found" },
  { key: "3:phone", id: "phone", accountId: 3, channel: "spotify", player: "Spotify", device: "Pixel", deviceKind: "phone", playing: true, positionMs: 30_000, at: new Date(at).toISOString(), can: ["play", "pause", "next", "previous", "seek", "volume", "shuffle", "repeat"],
    track: { id: "sp1", title: "Night Bus", artists: ["Orbit Club"], album: "Late", durationMs: 305_000, link: "https://open.spotify.com/track/sp1" }, lyricsState: "looking" },
];

export class NowMock {
  server: ReturnType<typeof Bun.serve>;
  calls: { method: string; path: string; query?: string; body?: unknown }[] = [];
  /** What the player view holds; `at` is the moment the positions were read. */
  playing: MediaSession[] = [];
  /** What `/api/v1/lyrics` answers, by title. */
  lyrics: Record<string, WispLyrics | null> = {};
  private streams = new Set<ReadableStreamDefaultController<string>>();

  constructor() {
    const self = this;
    this.server = Bun.serve({
      port: 0,
      async fetch(req) {
        if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return Response.json({ error: "unauthorized" }, { status: 401 });
        return self.route(req, new URL(req.url));
      },
    });
  }

  get url() { return `http://127.0.0.1:${this.server.port}`; }
  get streaming() { return this.streams.size; }
  stop() { for (const c of this.streams) try { c.close(); } catch { /* gone */ } this.server.stop(true); }
  private view() { return `data: ${JSON.stringify({ sessions: this.playing, now: new Date(now()).toISOString() })}\n\n`; }
  /** What plays changed: every live stream gets the view. */
  changed() { const b = this.view(); for (const c of this.streams) try { c.enqueue(b); } catch { this.streams.delete(c); } }
  controls() { return this.calls.filter((c) => c.path === "/api/v1/player/control").map((c) => c.body); }

  private async route(req: Request, u: URL): Promise<Response> {
    const p = u.pathname, m = req.method;
    const body = m !== "GET" && req.headers.get("content-type")?.startsWith("application/json") ? await req.json() : undefined;
    this.calls.push({ method: m, path: p, query: u.search, body });
    const json = (v: unknown, status = 200) => Response.json(v, { status });
    if (m === "GET" && p === "/api/v1/player") return json({ sessions: this.playing, now: new Date(now()).toISOString() });
    if (m === "GET" && p === "/api/v1/player/live") {
      let ctl!: ReadableStreamDefaultController<string>;
      const stream = new ReadableStream<string>({ start: (x) => { ctl = x; this.streams.add(x); x.enqueue(this.view()); }, cancel: () => { this.streams.delete(ctl); } });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    }
    if (m === "POST" && p === "/api/v1/player/control") {
      const b = body as { session: string; op: string };
      const s = this.playing.find((x) => x.key === b.session);
      if (!s) return json({ error: "no such session" }, 404);
      if (b.op === "pause" || b.op === "play") s.playing = b.op === "play";
      this.changed();
      return new Response(null, { status: 204 });
    }
    if (m === "GET" && p === "/api/v1/lyrics") return json({ lyrics: this.lyrics[u.searchParams.get("title") ?? ""] ?? null, state: "found" });
    if (m === "GET" && p === ART) return new Response(COVER, { headers: { "content-type": "image/svg+xml" } });
    return json({ error: "not found" }, 404);
  }
}
