// Writes test/shots/now.json and bar-now.json, the store screenshots'
// fixtures: the Now Playing view and the bar item rendered through the
// host harness against the Now server mock (test/now-mock.ts, an invented
// song on a web player) at the fixed clock, the popover over the strip.
// `bun run now/fixture.ts`, then `make shots EXT=now`.
import { pinClock, settle, writeFixture } from "../.pal/app/scripts/fixture-kit.ts";
import type { View } from "../.pal/sdk/src/protocol.ts";

// Before the mock and the harness load: the mock dates its sessions by the SDK's clock.
pinClock();
const { NowMock, TOKEN, sessions } = await import("../test/now-mock.ts");
const { now } = await import("../.pal/sdk/src/clock.ts");
const { Host } = await import("../.pal/host/test/harness.ts");

const mock = new NowMock();
mock.playing = sessions(now());
const host = await Host.bundled({ settings: { now: { settings: { url: mock.url, token: TOKEN } } }, only: ["now"], timeout: 8000 });

try {
  const p = host.loaded().find((l) => l.extension === "now")!.palettes;
  const meta = p.find((x) => x.name === "now-playing")!;
  const tree = await host.request<View>("view", { extension: "now", palette: "now-playing", args: { session: "7:tab" } });
  const next = (await host.pick("now", "now-playing", "now", "next-player")).view as View;
  const hosts = { hosts: { [mock.url]: "https://now.example" } };
  writeFixture("now", await settle({
    palettes: { "now-playing": { title: meta.title, icon: meta.icon, view: "view", tree } },
    effects: { "now-playing/now:next-player": { view: next } },
    shots: {
      "1-now-playing": { palette: "now-playing", keys: ["wait:400"], raw: true, caption: "The view: the cover, the progress, where it plays, the line playing bright among the lines around it" },
      "2-next-player": { palette: "now-playing", keys: ["d", "wait:400"], raw: true, caption: "d moves to the next player: Spotify on a phone, its lyrics still being looked for, with every key it takes" },
    },
  }, hosts));

  const item = await host.render("now", "playing", { reason: "cli" });
  writeFixture("bar-now", await settle({
    key: "now/playing",
    title: "Now playing",
    item: { ...item, refresh: undefined },
    shots: {
      "menubar": { target: "menubar", caption: "On the menu bar: the lyric line playing" },
      "popover": { target: "menubar", popover: true, caption: "A click opens the popover: the cover and the track, the bar ticking, the lyrics and the keys" },
      "sketchybar": { target: "sketchybar", caption: "On sketchybar: the note in the icon font, the line as the label" },
    },
  }, hosts));
  console.log(`now.json, bar-now.json: "${item.title}"`);
} finally {
  host.kill();
  mock.stop();
}
