// now against now-mock.ts: the server's first session as pal's `player`
// control with its own item and Now row, the transport where a player takes
// it, the Now Playing view with the synced lyrics following the song, `d`
// to the next player, the lyric line on the bar following the live stream,
// a Spotify session naming the Spotify extension as the same playback, and
// a system player from media shown with the server's lyrics lookup.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { hostname } from "node:os";
import type { BarItem, Item, View, ViewNode } from "../.pal/sdk/src/protocol.ts";
import type { MediaPlayer } from "@zcag/pal";
import { checkView } from "../.pal/sdk/src/view.ts";
import { Host } from "../.pal/host/test/harness.ts";
import { NowMock, TOKEN, sessions } from "./now-mock.ts";

const X = "now", P = "now-playing", ITEM = "playing";
const nodes = (n: ViewNode): ViewNode[] => [n, ...("children" in n && n.children ? n.children.flatMap(nodes) : [])];
const texts = (v: View) => nodes(v.tree).flatMap((n) => (n.type === "text" ? [n.value] : []));
const ids = (v: View) => v.actions.filter((a) => !a.hidden).map((a) => a.id);

describe("now", () => {
  let mock: NowMock;
  let host: Host;
  const controlled: { player: string; command: string }[] = [];
  const music: MediaPlayer = { id: "music", name: "Music", state: "playing", title: "Glass Morning", artist: "Fern Alder", album: "Greenhouse", artwork: null, url: null, app: null, position: 20, duration: 198 };
  const view = async (args?: unknown) => checkView(await host.request<View>("view", { extension: X, palette: P, args }));
  const published = () => host.published.get(`${X}\0player`);

  beforeAll(async () => {
    mock = new NowMock();
    mock.playing = sessions(Date.now());
    mock.lyrics = { "Glass Morning": { synced: true, lines: [{ at: 15_000, text: "Morning on the glass" }, { at: 25_000, text: "Green light through the pane" }] } };
    host = await Host.bundled({
      settings: { [X]: { settings: { url: mock.url, token: TOKEN } } }, only: [X], timeout: 8000,
      core: {
        "media.now_playing": () => ({ players: [music], system_wide: true }),
        "media.control": (p: { player: string; command: string }) => { controlled.push(p); return null; },
      },
    });
  });
  afterAll(() => { host.kill(); mock.stop(); });

  test("the player control is the first session, with its own item and Now row; the view shows its lyrics, only the transport it takes, and a pause goes to the server", async () => {
    expect(host.loaded().find((l) => l.extension === X)!.manifest.controls).toEqual(["player"]);
    await host.until(() => published()?.title === "Harbour Lights", 3000, "the web player published");
    expect(published()).toMatchObject({ app: "Web player", device: "Desk", state: "playing", artist: "The Low Tide", duration: 254, palette: P, item: ITEM, now: true, artwork: expect.stringMatching(/^data:image\/svg\+xml;base64,/) });
    expect(published()!.same).toBeUndefined();
    expect(mock.streaming).toBe(1);

    const v = await view();
    expect(v.title).toBe("Harbour Lights · The Low Tide");
    expect(texts(v)).toEqual(expect.arrayContaining(["With a coat that smells of rain", "So I wait where the gulls are", "And the radio keeps playing"]));
    expect(ids(v)).toEqual(expect.arrayContaining(["toggle", "next", "previous", "next-player", "copy", "open"]));
    expect(ids(v)).not.toContain("forward");
    expect(v.actions.find((a) => a.id === "open")!.title).toBe("Open in Web player");
    expect(await host.pick(X, P, "now", "copy")).toEqual({ copy: "With a coat that smells of rain" });

    // Seeking is not something this player takes: refused with the reason, nothing sent.
    expect(await host.pick(X, P, "now", "forward")).toMatchObject({ toast: { style: "failure", message: "Web player cannot seek from here" } });
    const paused = await host.pick(X, P, "now", "toggle");
    expect(mock.controls()).toEqual([{ session: "7:tab", op: "pause" }]);
    expect(nodes((paused.view as View).tree).some((n) => n.type === "badge" && n.text === "paused")).toBe(true);
    await host.until(() => published()?.state === "paused", 3000, "the pause published");
    expect(await host.pick(X, P, "now", "open")).toEqual({ open: "https://radio.example/h1" });

    const [row] = ((await host.request<{ extension: string; items: Item[] }[]>("suggest")) ?? []).filter((x) => x.extension === X).flatMap((x) => x.items);
    expect(row).toMatchObject({ id: "now", name: "Harbour Lights", subtitle: "The Low Tide · Web player on Desk", accessories: [{ text: expect.any(String) }, { tag: "paused" }] });
  });

  test("the lyric line on the bar follows the song from the live stream; paused it is the track, muted by the rule; nothing playing hides it", async () => {
    mock.playing = sessions(Date.now());
    mock.changed();
    await host.until(() => published()?.state === "playing", 3000, "playing again");
    const item = await host.render(X, ITEM, { reason: "show" }) as BarItem;
    expect(item).toMatchObject({ title: "With a coat that smells of rain", tooltip: "The Low Tide - Harbour Lights (Web player on Desk)", states: { playing: true, loaded: true } });
    expect(item.refresh).toBeGreaterThan(0);
    expect(texts((item.menu as { view: View }).view)).toContain("With a coat that smells of rain");
    await host.advance(7000);
    await host.until(() => host.updates(X, ITEM).some((i) => i.title === "And the radio keeps playing"), 3000, "the next line on the strip");
    mock.playing = mock.playing.map((s) => ({ ...s, playing: false }));
    mock.changed();
    await host.until(() => published()?.state === "paused", 3000, "paused");
    expect(await host.render(X, ITEM, { reason: "show" })).toMatchObject({ title: "Harbour Lights · The Low Tide", states: { playing: false, loaded: true } });
    mock.playing = [];
    mock.changed();
    await host.until(() => !published(), 3000, "withdrawn");
    expect(await host.render(X, ITEM, { reason: "show" })).toMatchObject({ hidden: true, empty: { tooltip: "Nothing playing" } });
  });

  test("a Spotify session leads like any other and names the Spotify extension as the same playback; d moves to the next player, media's transport runs on the lead", async () => {
    const [web, spotify] = sessions(Date.now());
    mock.playing = [spotify, web];
    mock.changed();
    await host.until(() => published()?.title === "Night Bus", 3000, "Spotify's session published");
    expect(published()).toMatchObject({ app: "Spotify", device: "Pixel", same: ["ext:spotify"], item: ITEM });
    const v = await view();
    expect(texts(v)).toContain("Looking for lyrics");
    expect(ids(v)).toEqual(expect.arrayContaining(["forward", "vol-up", "shuffle", "next-player", "use:7:tab"]));
    const next = await host.pick(X, P, "now", "next-player");
    expect((next.view as View).title).toBe("Harbour Lights · The Low Tide");
    mock.calls = [];
    await host.request("controls/run", { extension: X, control: "player", op: "play_pause", args: [] });
    expect(mock.controls()).toEqual([{ session: "3:phone", op: "pause" }]);
  });

  test("a tab on this machine names the browsers as the same playback, so media leaves their row to this item; Spotify here names its app too, the Apple TV its extension", async () => {
    const here = hostname().replace(/\.local$/i, "");
    const [web, spotify] = sessions(Date.now());
    mock.playing = [{ ...web, device: here }];
    mock.changed();
    await host.until(() => published()?.device === here, 3000, "the tab published");
    expect(published()!.same).toEqual(expect.arrayContaining(["com.google.Chrome", "com.apple.Safari", "org.chromium.Chromium"]));
    mock.playing = [{ ...spotify, device: here }];
    mock.changed();
    await host.until(() => published()?.app === "Spotify", 3000, "Spotify here published");
    expect(published()!.same).toEqual(["ext:spotify", "com.spotify.client"]);
    mock.playing = [{ ...web, device: "Apple TV", deviceKind: "tv" }];
    mock.changed();
    await host.until(() => published()?.device === "Apple TV", 3000, "the Apple TV published");
    expect(published()!.same).toEqual(["ext:appletv"]);
  });

  test("a system player from media: its track with the server's lyrics, the transport through the core", async () => {
    const v = await view({ system: "music" });
    expect(v.title).toBe("Glass Morning · Fern Alder");
    expect(texts(v)).toEqual(expect.arrayContaining(["Morning on the glass", "Green light through the pane"]));
    expect(mock.calls.find((c) => c.path === "/api/v1/lyrics")!.query).toBe("?title=Glass+Morning&artist=Fern+Alder&album=Greenhouse&durationMs=198000");
    expect(ids(v)).toEqual(["toggle", "next", "previous", "players", "copy"]);
    await host.pick(X, P, "now", "toggle");
    expect(controlled).toEqual([{ player: "music", command: "play_pause" }]);
    expect(await view({ system: "gone" })).toMatchObject({ actions: [{ id: "lead" }] });
  });
});
