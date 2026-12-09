// Writes test/shots/theater.json and bar-theater.json: the
// store screenshots' fixture. The rows and the popovers come out of the
// real extension run through the host harness against the tests' mock
// stack (test/theater-mock.ts), its titles swapped for
// invented ones first and every poster drawn here as an SVG (the mock's
// are a few bytes, and a real film's art is someone's); nothing here is
// the owner's. `make shots EXT=theater`.
import { Host, stored } from "../.pal/host/test/harness.ts";
import * as M from "../test/theater-mock.ts";
import { pinClock, seeded, settle, writeFixture } from "../.pal/app/scripts/fixture-kit.ts";
import manifest from "./pal.json" with { type: "json" };

// ---- invented titles over the mock's (the tests keep theirs) ----------------------------------

const me = "deniz";
Object.assign(M.JF_ITEMS.snatch, { Name: "The Salt Road", ProductionYear: 2019, Overview: "Two brothers drive a salt caravan across a drying lake.", Genres: ["Drama", "Adventure"] });
Object.assign(M.JF_ITEMS.barry, { Name: "The Lighthouse Keeper", SeriesName: "Harbour Lights", Overview: "A storm cuts the island off for a night." });
Object.assign(M.JF_ITEMS.barry5!, { SeriesName: "Harbour Lights", Name: "The Ferry Strike" });
Object.assign(M.JF_ITEMS.venture!, { Name: "Low Tide", SeriesName: "Copper Valley" });
Object.assign(M.JF_ITEMS.lasso, { Name: "Northern Line", Overview: "A night-shift tram crew and the city they keep awake." });
Object.assign(M.JF_ITEMS.totoro, { Name: "Paper Lanterns", Overview: "Two sisters and a festival that never ends.", Genres: ["Animation"] });
for (const s of M.JF_SESSIONS) if (s.UserName === "cagdas") s.UserName = me;
for (const r of M.SEERR_REQUESTS) if (r.requestedBy.displayName === "cagdas") r.requestedBy.displayName = me;
Object.assign(M.SEERR_TITLES["movie/438631"] as object, { title: "Glass Harvest", posterPath: "/glass-harvest.jpg", overview: "A farming colony on a planet of mirrors." });
Object.assign(M.SEERR_TITLES["tv/90228"] as object, { name: "Glass Harvest: Origins", posterPath: "/glass-harvest-origins.jpg", overview: "A century before the first harvest." });
const movie = M.RADARR_QUEUE[0]!.movie, series = M.SONARR_QUEUE[0]!.series;
Object.assign(movie, { title: "Iron Meridian", overview: "A surveyor follows a railway nobody finished.", images: [{ coverType: "poster", remoteUrl: "https://img/iron-meridian.jpg" }] });
Object.assign(series, { title: "Northern Line", titleSlug: "northern-line", network: "Harbor TV", images: [{ coverType: "poster", remoteUrl: "https://img/northern-line.jpg" }] });
M.RADARR_QUEUE[0]!.title = "Iron.Meridian.2023.1080p.WEB-DL";
Object.assign(M.SONARR_QUEUE[0]!, { title: "Northern.Line.S04E01.PROPER.1080p.WEB.h264-TRAM", statusMessages: [{ title: "Northern.Line.S04E01", messages: ["Episode file already imported at a higher quality"] }] });
M.SONARR_QUEUE[0]!.episode.title = "Last Tram";
M.SONARR_CALENDAR[0]!.title = "Signal Failure";
Object.assign(M.SAB_QUEUE.slots[0]!, { filename: "Iron.Meridian.2023.1080p.WEB-DL" });
Object.assign(M.SAB_QUEUE.slots[1]!, { filename: "Northern.Line.S04E08.1080p.WEB" });
Object.assign(M.TORRENTS[0]!, { name: "northern.line.s04e04.1080p.web.h264-tram" });
Object.assign(M.TORRENTS[1]!, { name: "The Quiet Orbit.epub" });
Object.assign(M.TORRENTS[2]!, { name: "Glass.Harvest.2021.2160p" });
// Indexers named for what they are, not after real sites; the search is a Linux image, the plain legal case.
const rename: Record<string, string> = { NZBgeek: "Northwind", EZTV: "Mirrorlist", YTS: "Archive" };
for (const i of M.INDEXERS) i.name = rename[i.name] ?? i.name;
for (const r of M.RELEASES) { r.indexer = rename[r.indexer] ?? r.indexer; r.infoUrl = `https://indexer.example/${r.indexerId}`; }

// ---- posters: a gradient, a shape and the title, the same for a title every run ----------------

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
function poster(title: string, seed: number): string {
  const r = seeded(seed), hue = Math.floor(r() * 360), hue2 = (hue + 40 + Math.floor(r() * 80)) % 360;
  const words = title.toUpperCase().split(" ");
  const lines = words.reduce<string[]>((a, w) => (a.length && (a.at(-1)! + " " + w).length <= 10 ? [...a.slice(0, -1), a.at(-1) + " " + w] : [...a, w]), []);
  const body = `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 55% 42%)"/><stop offset="1" stop-color="hsl(${hue2} 60% 14%)"/></linearGradient></defs>`
    + `<rect width="200" height="300" fill="url(#g)"/><circle cx="${60 + r() * 80}" cy="${90 + r() * 40}" r="${34 + r() * 22}" fill="hsl(${hue2} 80% 75%)" opacity=".55"/>`
    + `<path d="M0 ${200 + r() * 30} Q100 ${160 + r() * 30} 200 ${205 + r() * 30} V300 H0z" fill="hsl(${hue} 50% 10%)" opacity=".7"/>`
    + lines.map((l, i) => `<text x="100" y="${236 + i * 22 - (lines.length - 1) * 11}" text-anchor="middle" font-family="Georgia, serif" font-size="19" font-weight="700" fill="#fff" letter-spacing="1">${esc(l)}</text>`).join("");
  return `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300">${body}</svg>`).toString("base64")}`;
}
/** A token in a picture's address (a Jellyfin id, a poster path) to the title it shows. */
const POSTERS: Record<string, string> = {
  "/Items/aaa1/": "The Salt Road", "/Items/ser1/": "Harbour Lights", "/Items/bbb2/": "Harbour Lights", "/Items/ccc3/": "Northern Line", "/Items/ddd4/": "Paper Lanterns", "/Items/ser2/": "Copper Valley",
  "/glass-harvest.jpg": "Glass Harvest", "/glass-harvest-origins.jpg": "Glass Harvest: Origins", "/iron-meridian.jpg": "Iron Meridian", "/northern-line.jpg": "Northern Line",
};
const drawn = Object.fromEntries(Object.entries(POSTERS).map(([k, t], i) => [k, poster(t, [...t].reduce((n, c) => n * 31 + c.charCodeAt(0), 7) >>> 0 || i)]));
for (const [k, v] of Object.entries(drawn)) { const id = /^\/Items\/(\w+)\/$/.exec(k)?.[1]; if (id) M.jfPosters[id] = v; }

/** A backdrop: a sky, a low sun and three ridges, in the title's colours. */
function backdrop(seed: number): string {
  const r = seeded(seed), hue = Math.floor(r() * 360), hue2 = (hue + 30 + Math.floor(r() * 60)) % 360;
  const ridge = (y: number, l: number, o: number) => `<path d="M0 ${y} Q${200 + r() * 100} ${y - 60 - r() * 50} 400 ${y - 10} T800 ${y - 20 + r() * 30} V450 H0z" fill="hsl(${hue2} 45% ${l}%)" opacity="${o}"/>`;
  const body = `<defs><linearGradient id="k" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 55% 22%)"/><stop offset=".7" stop-color="hsl(${hue2} 65% 58%)"/></linearGradient><radialGradient id="g"><stop offset="0" stop-color="hsl(${hue2} 90% 85%)"/><stop offset="1" stop-color="hsl(${hue2} 90% 70%)" stop-opacity="0"/></radialGradient></defs>`
    + `<rect width="800" height="450" fill="url(#k)"/><circle cx="${420 + r() * 260}" cy="${190 + r() * 40}" r="120" fill="url(#g)"/><circle cx="${520 + r() * 100}" cy="230" r="${28 + r() * 14}" fill="hsl(${hue2} 90% 88%)"/>`
    + ridge(300, 32, 0.75) + ridge(350, 20, 0.85) + ridge(400, 10, 0.95);
  return `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" width="800" height="450" preserveAspectRatio="xMidYMid slice">${body}</svg>`).toString("base64")}`;
}
/** A title logo: the name set in a display face, white on nothing. */
function logo(title: string): string {
  const name = title.toUpperCase();
  const body = `<text x="0" y="62" font-family="Georgia, serif" font-size="58" font-weight="700" letter-spacing="6" fill="#fff">${esc(name)}</text>`;
  return `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${name.length * 46} 80">${body}</svg>`).toString("base64")}`;
}
/** The series and the film with art beyond a poster: a backdrop and a logo each. */
const ART: Record<string, string> = { ser1: "Harbour Lights", aaa1: "The Salt Road", ser2: "Copper Valley" };
for (const [id, t] of Object.entries(ART)) { M.jfArt[`${id}/Backdrop`] = backdrop([...t].reduce((n, c) => n * 17 + c.charCodeAt(0), 3) >>> 0); M.jfArt[`${id}/Logo`] = logo(t); }
Object.assign(M.JF_ITEMS.snatch, { BackdropImageTags: ["b1"], ImageTags: { ...M.JF_ITEMS.snatch.ImageTags, Logo: "l1" } });
Object.assign(M.JF_ITEMS.barry, { Chapters: [{ StartPositionTicks: 0, Name: "Opening" }, { StartPositionTicks: 16_000_000_000, Name: "End Credits" }] });
/** Every picture address with a token swapped for its poster (before `settle`, which would inline the mock's few bytes). */
const withPosters = <T>(v: T): T => JSON.parse(JSON.stringify(v).replace(/https?:\/\/[^\s"')\]]+/g, (url) => {
  const key = Object.keys(drawn).find((k) => url.includes(k));
  return key ? drawn[key]! : url;
}));

for (const k of Object.keys(process.env)) if (k.startsWith("PAL_THEATER_")) delete process.env[k];
pinClock();
stored.clear();
const icon = manifest.icon;
const host = await Host.bundled({ settings: { theater: { settings: M.SETTINGS } }, timeout: 20000, core: { "extensions.list": () => [{ name: "appletv", version: "1", root: "/x", loaded: true, bundled: false }] } });
try {
  const loaded = (await host.hello()).extensions.find((x) => x.name === "theater")!;
  const meta = (name: string) => loaded.palettes.find((p) => p.name === name)!;
  const list = (p: string, q?: string, ctx?: Record<string, unknown>) => host.list("theater", p, q, ctx as never);
  const pal = async (name: string, extra: Record<string, unknown> = {}) => { const m = meta(name); return { title: m.title, icon, placeholder: m.placeholder, live: m.live || undefined, items: await list(name), ...extra }; };
  const search = async (name: string, queries: string[]) => { const m = meta(name); const byQuery: Record<string, unknown> = {}; for (const q of ["", ...queries]) byQuery[q] = await list(name, q); return { title: m.title, icon, input: true, placeholder: m.placeholder, byQuery }; };
  const fixture = {
    palettes: {
      theater: await pal("theater"),
      jellyfin: await pal("jellyfin"),
      "jellyfin-play": { ...(await pal("jellyfin-play")), title: "Resume Snatch on", items: await list("jellyfin-play", "", { args: { item: "aaa1", name: "Snatch" } }) },
      "seerr-requests": await pal("seerr-requests"),
      sonarr: await pal("sonarr"),
      downloads: await pal("downloads"),
      "prowlarr-search": await search("prowlarr-search", ["ubuntu"]),
    },
    effects: { "downloads/cmd:limit": await host.pick("theater", "downloads", "cmd:limit") },
    shots: {
      "1-theater": { palette: "theater", keys: ["down*3", "wait:300"], caption: "Every service of the home media stack on one list: its version, what it is doing, and what needs a hand" },
      "2-jellyfin": { palette: "jellyfin", keys: ["down", "wait:300"], caption: "Jellyfin: what you are halfway through, the next episode and what just arrived; Enter resumes it on the TV or in the browser" },
      "3-play-on": { palette: "jellyfin-play", keys: ["down*3", "wait:300"], caption: "Play on: every Jellyfin app that is open, plus the browser and the Apple TV app, opened first when closed; it resumes where you left off" },
      "4-requests": { palette: "seerr-requests", caption: "Requests: the pending ones first with who asked, 4K and where each one stands; approve or decline from the row" },
      "5-sonarr": { palette: "sonarr", keys: ["down*7", "wait:300"], caption: "Sonarr: its commands, its health, an import stuck in the queue with the reason, and what airs this week" },
      "6-downloads": { palette: "downloads", keys: ["down*2", "wait:300"], caption: "SABnzbd and qBittorrent in one list: speed, time left and size; pause everything or set a limit" },
    },
  };
    const hosts = { [M.BASE]: "https://media.home.example" };
  writeFixture("theater", await settle(withPosters(fixture), { hosts }));
  // The Apple TV's Jellyfin app (the setting) plays what the bar shows; the TV mock's Barry session moved to it.
  Object.assign(M.JF_SESSIONS[0]!, { DeviceName: "Apple TV", Client: "Neptune" });
  const playing = await host.render("theater", "playing", { reason: "cli" });
  const barFixture = {
    key: "theater/playing",
    title: manifest.bar.playing.title,
    item: playing,
    shots: {
      "menubar": { target: "menubar", caption: "On the menu bar: what plays, the position as a fill" },
      "popover": { target: "menubar", popover: true, caption: "A click opens the remote: the backdrop, when the credits roll and when it ends, the transport, the devices to move it to in one click, and what is next" },
      "sketchybar": { target: "sketchybar", caption: "On sketchybar: what plays, muted while paused" },
    },
  };
  writeFixture("bar-theater", await settle(withPosters(barFixture), { hosts }));
  console.log(`${fixture.palettes.theater.items.length} service rows, ${fixture.palettes.downloads.items.length} download rows, bar title ${playing.title}`);
} finally {
  await host.close();
  M.server.stop(true);
}
