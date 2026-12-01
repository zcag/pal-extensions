// wisp's Now playing against wisp-mock.ts: Wisp's players as pal's
// `player` control (Spotify's own left to the Spotify extension while it is
// signed in), the transport where a player takes it, the Now Playing view
// with the synced lyrics following the song, `d` to the next player, the
// lyric line on the bar, a `player.changed` on the stream read again, and a
// system player from media shown with Wisp's lyrics lookup.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BarItem, View, ViewNode } from "../.pal/sdk/src/protocol.ts";
import type { MediaPlayer } from "@zcag/pal";
import { checkView } from "../.pal/sdk/src/view.ts";
import { Host } from "../.pal/host/test/harness.ts";
import { TOKEN, WispMock, sessions } from "./wisp-mock.ts";

const X = "wisp", P = "now-playing";
const nodes = (n: ViewNode): ViewNode[] => [n, ...("children" in n && n.children ? n.children.flatMap(nodes) : [])];
const texts = (v: View) => nodes(v.tree).flatMap((n) => (n.type === "text" ? [n.value] : []));
const ids = (v: View) => v.actions.filter((a) => !a.hidden).map((a) => a.id);

describe("wisp now playing", () => {
  let mock: WispMock;
  let host: Host;
  let spotifySignedIn = true;
  const controlled: { player: string; command: string }[] = [];
  const music: MediaPlayer = { id: "music", name: "Music", state: "playing", title: "Glass Morning", artist: "Fern Alder", album: "Greenhouse", artwork: null, url: null, app: null, position: 20, duration: 198 };
  const view = async (args?: unknown) => checkView(await host.request<View>("view", { extension: X, palette: P, args }));
  const published = () => host.published.get(`${X}\0player`);
  const controls = () => mock.calls.filter((c) => c.path === "/api/v1/player/control").map((c) => c.body);

  beforeAll(async () => {
    mock = new WispMock();
    mock.playing = sessions(Date.now());
    mock.lyrics = { "Glass Morning": { synced: true, lines: [{ at: 15_000, text: "Morning on the glass" }, { at: 25_000, text: "Green light through the pane" }] } };
    host = await Host.bundled({
      settings: { [X]: { settings: { url: mock.url, token: TOKEN } } }, only: [X], timeout: 8000,
      core: {
        "extensions.list": () => [{ name: "spotify", loaded: true }, { name: X, loaded: true }],
        "states.get": (p: { name: string }) => (p.name === "spotify/signed_in" ? spotifySignedIn : null),
        "media.now_playing": () => ({ players: [music], system_wide: true }),
        "media.control": (p: { player: string; command: string }) => { controlled.push(p); return null; },
      },
    });
  });
  afterAll(() => { host.kill(); mock.stop(); });

  test("the player control is the web player while Spotify's extension has Spotify; the view shows its lyrics, only the transport it takes, and a pause goes to Wisp", async () => {
    expect(host.loaded().find((l) => l.extension === X)!.manifest.controls).toEqual(["player"]);
    await host.until(() => published()?.title === "Harbour Lights", 3000, "the web player published");
    expect(published()).toMatchObject({ app: "Web player", device: "Desk", state: "playing", artist: "The Low Tide", duration: 254, palette: P, item: "lyrics", artwork: expect.stringMatching(/^data:image\/svg\+xml;base64,/) });

    mock.playing = sessions(Date.now());
    const v = await view();
    expect(v.title).toBe("Harbour Lights · The Low Tide");
    expect(texts(v)).toEqual(expect.arrayContaining(["With a coat that smells of rain", "So I wait where the gulls are", "And the radio keeps playing"]));
    expect(ids(v)).toEqual(["toggle", "next", "previous", "copy", "open"]);
    expect(v.actions.find((a) => a.id === "open")!.title).toBe("Open in Web player");
    expect(nodes(v.tree).flatMap((n) => (n.type === "badge" ? [n.text] : []))).toEqual(["repeat", "Desk 40%"]);
    expect(await host.pick(X, P, "now", "copy")).toEqual({ copy: "With a coat that smells of rain" });

    // Seeking is not something this player takes: refused with the reason, nothing sent.
    expect(await host.pick(X, P, "now", "forward")).toMatchObject({ toast: { style: "failure", message: "Web player cannot seek from here" } });
    const paused = await host.pick(X, P, "now", "toggle");
    expect(controls()).toEqual([{ session: "7:tab", op: "pause" }]);
    expect(nodes((paused.view as View).tree).some((n) => n.type === "badge" && n.text === "paused")).toBe(true);
    await host.until(() => published()?.state === "paused", 3000, "the pause published");
    expect(await host.pick(X, P, "now", "open")).toEqual({ open: "https://radio.example/h1" });
  });

  test("the lyric line on the bar follows the song and is gone once nothing plays", async () => {
    mock.playing = sessions(Date.now());
    mock.emit("player.changed", { accountId: 7 });
    await host.until(() => published()?.state === "playing", 3000, "playing again");
    const item = await host.render(X, "lyrics", { reason: "show" }) as BarItem;
    expect(item).toMatchObject({ title: "With a coat that smells of rain", tooltip: "The Low Tide - Harbour Lights (Desk)" });
    expect(item.refresh).toBeGreaterThan(0);
    expect(texts((item.menu as { view: View }).view)).toContain("With a coat that smells of rain");
    await host.advance(7000);
    await host.until(() => host.updates(X, "lyrics").some((i) => i.title === "And the radio keeps playing"), 3000, "the next line on the strip");
    mock.playing = mock.playing.map((s) => ({ ...s, playing: false }));
    mock.emit("player.changed", { accountId: 7 });
    await host.until(() => published()?.state === "paused", 3000, "paused");
    expect(await host.render(X, "lyrics", { reason: "show" })).toMatchObject({ hidden: true, empty: { tooltip: "The Low Tide - Harbour Lights, paused" } });
  });

  test("Spotify signed out: Wisp's Spotify session leads, the view offers the next player, and media's transport runs on it", async () => {
    spotifySignedIn = false;
    mock.playing = sessions(Date.now());
    await host.advance(31_000);
    mock.emit("player.changed", { accountId: 3 });
    await host.until(() => published()?.title === "Night Bus", 3000, "Spotify's session published");
    const v = await view();
    expect(texts(v)).toContain("Looking for lyrics");
    expect(ids(v)).toEqual(expect.arrayContaining(["forward", "vol-up", "shuffle", "next-player", "use:7:tab"]));
    const next = await host.pick(X, P, "now", "next-player");
    expect((next.view as View).title).toBe("Harbour Lights · The Low Tide");
    mock.calls = [];
    await host.request("controls/run", { extension: X, control: "player", op: "play_pause", args: [] });
    expect(controls()).toEqual([{ session: "3:phone", op: "pause" }]);
  });

  test("a system player from media: its track with Wisp's lyrics, the transport through the core", async () => {
    const v = await view({ system: "music" });
    expect(v.title).toBe("Glass Morning · Fern Alder");
    expect(texts(v)).toEqual(expect.arrayContaining(["Morning on the glass", "Green light through the pane"]));
    expect(mock.calls.find((c) => c.path === "/api/v1/lyrics")!.query).toBe("?title=Glass+Morning&artist=Fern+Alder&album=Greenhouse&durationMs=198000");
    expect(ids(v)).toEqual(["toggle", "next", "previous", "wisp-players", "copy"]);
    await host.pick(X, P, "now", "toggle");
    expect(controlled).toEqual([{ player: "music", command: "play_pause" }]);
    expect(await view({ system: "gone" })).toMatchObject({ actions: [{ id: "lead" }] });
  });
});
