// Writes test/shots/theater.json and bar-theater.json: the
// store screenshots' fixture. The rows and the popovers come out of the
// real extension run through the host harness against the tests' mock
// stack (test/theater-mock.ts), its titles swapped first for the Blender
// open movies, whose posters and frames are CC BY and kept in
// test/theater-art (CREDITS.md); nothing here is the owner's.
// `make shots EXT=theater`.
import { readFileSync } from "node:fs";
import { Host, stored } from "../.pal/host/test/harness.ts";
import * as M from "../test/theater-mock.ts";
import { pinClock, settle, writeFixture } from "../.pal/app/scripts/fixture-kit.ts";
import manifest from "./pal.json" with { type: "json" };

// ---- the open movies over the mock's titles (the tests keep theirs) ---------------------------

const me = "deniz";
Object.assign(M.JF_ITEMS.snatch, { Name: "Sintel", ProductionYear: 2010, Overview: "A lonely young woman searches for the baby dragon she raised.", Genres: ["Animation", "Fantasy"], RunTimeTicks: 8_880_000_000 });
Object.assign(M.JF_ITEMS.venture!, { Name: "Alpha", SeriesName: "Spring" });
Object.assign(M.JF_ITEMS.lasso, { Name: "Cosmos Laundromat", Overview: "A suicidal sheep meets a mysterious salesman who offers him the gift of a lifetime." });
Object.assign(M.JF_ITEMS.totoro, { Name: "Big Buck Bunny", ProductionYear: 2008, Overview: "A large rabbit takes his revenge on three bullying rodents.", Genres: ["Animation", "Comedy"], RunTimeTicks: 5_960_000_000 });
for (const s of M.JF_SESSIONS) if (s.UserName === "cagdas") s.UserName = me;
for (const r of M.SEERR_REQUESTS) if (r.requestedBy.displayName === "cagdas") r.requestedBy.displayName = me;
Object.assign(M.SEERR_TITLES["movie/438631"] as object, { title: "Sprite Fright", posterPath: "/sprite-fright.jpg", overview: "Teenagers on a forest weekend meet the mushroom folk." });
Object.assign(M.SEERR_TITLES["tv/90228"] as object, { name: "Charge", posterPath: "/charge.jpg", overview: "An old man guards the last power plant." });
const movie = M.RADARR_QUEUE[0]!.movie, series = M.SONARR_QUEUE[0]!.series;
Object.assign(movie, { title: "Elephants Dream", overview: "Two men explore a machine-like world that may be only in their minds.", images: [{ coverType: "poster", remoteUrl: "https://img/elephants-dream.jpg" }] });
Object.assign(series, { title: "Cosmos Laundromat", titleSlug: "cosmos-laundromat", network: "Blender Studio", images: [{ coverType: "poster", remoteUrl: "https://img/cosmos-laundromat.jpg" }] });
M.RADARR_QUEUE[0]!.title = "Elephants.Dream.2006.1080p.WEB-DL";
Object.assign(M.SONARR_QUEUE[0]!, { title: "Cosmos.Laundromat.S01E02.PROPER.1080p.WEB.h264", statusMessages: [{ title: "Cosmos.Laundromat.S01E02", messages: ["Episode file already imported at a higher quality"] }] });
M.SONARR_QUEUE[0]!.episode.title = "Second Cycle";
M.SONARR_CALENDAR[0]!.title = "Third Cycle";
Object.assign(M.SAB_QUEUE.slots[0]!, { filename: "Elephants.Dream.2006.1080p.WEB-DL" });
Object.assign(M.SAB_QUEUE.slots[1]!, { filename: "Cosmos.Laundromat.S01E04.1080p.WEB" });
Object.assign(M.TORRENTS[0]!, { name: "cosmos.laundromat.s01e03.1080p.web.h264" });
Object.assign(M.TORRENTS[1]!, { name: "The Quiet Orbit.epub" });
Object.assign(M.TORRENTS[2]!, { name: "Charge.2022.2160p" });
// Indexers named for what they are, not after real sites; the search is a Linux image, the plain legal case.
const rename: Record<string, string> = { NZBgeek: "Northwind", EZTV: "Mirrorlist", YTS: "Archive" };
for (const i of M.INDEXERS) i.name = rename[i.name] ?? i.name;
for (const r of M.RELEASES) { r.indexer = rename[r.indexer] ?? r.indexer; r.infoUrl = `https://indexer.example/${r.indexerId}`; }

// ---- the pictures --------------------------------------------------------------------------------

const art = (name: string) => `data:image/jpeg;base64,${readFileSync(new URL(`../test/theater-art/${name}.jpg`, import.meta.url)).toString("base64")}`;
/** A token in a picture's address (a Jellyfin id, a poster path) to its poster. */
const POSTERS: Record<string, string> = {
  "/Items/aaa1/": "sintel-poster", "/Items/ser1/": "tos-poster", "/Items/ccc3/": "cosmos-poster", "/Items/ddd4/": "bbb-poster", "/Items/ser2/": "spring-poster",
  "/sprite-fright.jpg": "sprite-poster", "/charge.jpg": "charge-poster", "/elephants-dream.jpg": "elephants-poster", "/cosmos-laundromat.jpg": "cosmos-poster",
};
const drawn = Object.fromEntries(Object.entries(POSTERS).map(([k, f]) => [k, art(f)]));
for (const [k, v] of Object.entries(drawn)) { const id = /^\/Items\/(\w+)\/$/.exec(k)?.[1]; if (id) M.jfPosters[id] = v; }
const BACKDROPS: Record<string, string> = { ser1: "tos-backdrop", aaa1: "sintel-backdrop", ser2: "spring-backdrop", ccc3: "cosmos-backdrop", ddd4: "bbb-backdrop" };
for (const [id, f] of Object.entries(BACKDROPS)) M.jfArt[`${id}/Backdrop`] = art(f);
for (const it of [M.JF_ITEMS.snatch, M.JF_ITEMS.totoro, M.JF_ITEMS.lasso]) Object.assign(it, { BackdropImageTags: ["b1"] });
// Tears of Steel as a series: the first three watched, the fourth half way and playing, the fifth next, a second season to come; each episode a frame of the film.
const STILLS = [20, 40, 95, 120, 150, 205, 260, 300, 330, 360, 395, 450];
const SEASON1 = [
  ["Oude Kerk", "Celia comes back to the church where she and Thom broke up, ten years and one war later."], ["The Bridge", "A rehearsal on the bridge goes wrong when the machines answer."], ["Rehearsal", "The team builds a copy of the moment they want to change."],
  ["Memory", "Thom is wired into the simulation to relive the day he left."], ["Celia", "Inside the memory, Celia does not say what she said the first time."], ["Thom", "The last chance to change the past, with the robots at the dome."],
];
const SEASON2 = ["Simulation", "The Dome", "Old Machines", "Rotterdam Lock", "Tears", "Steel"];
const episode = (key: string, s: number, e: number, name: string, overview: string, played: boolean, aired: string) => {
  const it = (M.JF_ITEMS[key] ??= { Id: `tos${s}${e}`, Name: name, Type: "Episode" }) as Record<string, unknown>;
  Object.assign(it, { Name: name, SeriesName: "Tears of Steel", SeriesId: "ser1", SeasonName: `Season ${s}`, ParentIndexNumber: s, IndexNumber: e, Overview: overview, RunTimeTicks: 17_791_630_000, PremiereDate: aired, ImageTags: { Primary: `still${s}${e}` } });
  if (played) it.UserData = { Played: true, PlaybackPositionTicks: 0 };
  M.jfPosters[it.Id as string] = art(`tos-${STILLS[(s - 1) * 6 + e - 1]}`);
  return key;
};
M.JF_EPISODES.ser1 = [
  ...SEASON1.map(([n, o], i) => episode(i === 3 ? "barry" : i === 4 ? "barry5" : `tos1${i + 1}`, 1, i + 1, n!, o!, i < 3, `2025-0${3 + Math.floor(i / 2)}-${String(4 + (i % 2) * 7).padStart(2, "0")}T20:00:00Z`)),
  ...SEASON2.map((n, i) => episode(`tos2${i + 1}`, 2, i + 1, n, "", false, `2026-0${2 + Math.floor(i / 2)}-${String(5 + (i % 2) * 7).padStart(2, "0")}T20:00:00Z`)),
];
// The episode playing: an intro and the credits as segments, two audio tracks and the subtitles a release carries.
const sub = (Index: number, DisplayTitle: string) => ({ Type: "Subtitle", Index, DisplayTitle });
Object.assign(M.JF_ITEMS.barry, { MediaStreams: [{ Type: "Audio", Index: 1, DisplayTitle: "English - Dolby Digital+ - 5.1 - Default", IsDefault: true }, { Type: "Audio", Index: 2, DisplayTitle: "Dutch - AAC - Stereo" }, sub(3, "English - SUBRIP"), sub(4, "SDH - English - Hearing Impaired - SUBRIP"), sub(5, "Dutch - SUBRIP"), sub(6, "German - SUBRIP"), sub(7, "French - SUBRIP"), sub(8, "Turkish - SUBRIP")] });
M.JF_SEGMENTS.bbb2 = [{ Type: "Intro", StartTicks: 0, EndTicks: 900_000_000 }, { Type: "Outro", StartTicks: 16_000_000_000, EndTicks: 17_791_630_000 }];
// The Movies library: the two films above and three more, one watched, one half way.
const film = (key: string, Id: string, Name: string, ProductionYear: number, minutes: number, poster: string, UserData: Record<string, unknown>) => {
  M.JF_ITEMS[key] = { Id, Name, Type: "Movie", ProductionYear, RunTimeTicks: minutes * 600_000_000, ImageTags: { Primary: "p" }, UserData };
  M.jfPosters[Id] = art(poster);
  return key;
};
M.JF_IN_LIB.lib1 = ["snatch", "totoro", film("ed", "eee5", "Elephants Dream", 2006, 11, "elephants-poster", { Played: true }), film("sf", "fff6", "Sprite Fright", 2021, 29, "sprite-poster", { PlaybackPositionTicks: 5_400_000_000 }), film("ch", "ggg7", "Charge", 2022, 4, "charge-poster", {})];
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
      "jellyfin-library": { title: "Movies", icon, view: "view", tree: await host.request("view", { extension: "theater", palette: "jellyfin-library", args: { lib: "lib1" } }) },
      "jellyfin-series": { title: "Tears of Steel", icon, view: "view", tree: await host.request("view", { extension: "theater", palette: "jellyfin-series", args: { series: "ser1" } }) },
      "seerr-requests": await pal("seerr-requests"),
      downloads: await pal("downloads"),
      "prowlarr-search": await search("prowlarr-search", ["ubuntu"]),
    },
    effects: { "downloads/cmd:limit": await host.pick("theater", "downloads", "cmd:limit") },
    shots: {
      "1-theater": { palette: "theater", keys: ["down*3", "wait:300"], caption: "Every service of the home media stack on one list: its version, what it is doing, and what needs a hand" },
      "2-jellyfin": { palette: "jellyfin", keys: ["down", "wait:300"], raw: true, caption: "Jellyfin: what you are halfway through, the next episode and what just arrived; Enter resumes it on the TV or in the browser" },
      "3-episodes": { palette: "jellyfin-series", keys: ["wait:400"], raw: true, caption: "A series as a page: the seasons as tabs with what is left of each, the episodes with their stills and how far in; it opens on the one that is next" },
      "4-library": { palette: "jellyfin-library", keys: ["wait:400"], raw: true, caption: "A library as a wall of posters, each saying what is left of it; the arrows walk it, typing filters the whole library" },
      "5-requests": { palette: "seerr-requests", caption: "Requests: the pending ones first with who asked, 4K and where each one stands; approve or decline from the row" },
      "6-downloads": { palette: "downloads", keys: ["down*2", "wait:300"], caption: "SABnzbd and qBittorrent in one list: speed, time left and size; pause everything or set a limit" },
    },
  };
    const hosts = { [M.BASE]: "https://media.home.example" };
  writeFixture("theater", await settle(withPosters(fixture), { hosts }));
  // The Apple TV's Jellyfin app (the setting) plays what the bar shows; the TV mock's Barry session moved to it.
  Object.assign(M.JF_SESSIONS[0]!, { DeviceName: "Apple TV", Client: "Neptune" });
  const playing = await host.render("theater", "playing", { reason: "cli" });
  const subtitles = await host.barAction("theater", "playing", "tracks:subs");
  const barFixture = {
    key: "theater/playing",
    title: manifest.bar.playing.title,
    item: playing,
    effects: { "tracks:subs": subtitles },
    shots: {
      "menubar": { target: "menubar", caption: "On the menu bar: what plays, the position as a fill" },
      "popover": { target: "menubar", popover: true, caption: "A click opens the remote: the backdrop, the intro and the credits marked on the bar with when they roll, the transport, audio and subtitles, and the devices to move it to in one click" },
      "popover-subtitles": { target: "menubar", popover: true, keys: ["c", "wait:300"], caption: "c lists the subtitles the episode has, a click switches the TV to one; a lists the audio tracks" },
      "sketchybar": { target: "sketchybar", caption: "On sketchybar: what plays, muted while paused" },
    },
  };
  writeFixture("bar-theater", await settle(withPosters(barFixture), { hosts }));
  console.log(`${fixture.palettes.theater.items.length} service rows, ${fixture.palettes.downloads.items.length} download rows, bar title ${playing.title}`);
} finally {
  await host.close();
  M.server.stop(true);
}
