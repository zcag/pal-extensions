// Writes test/shots/wisp.json and bar-wisp.json, the store screenshots'
// fixtures: the inbox listed through the host harness against the Wisp
// mock (test/wisp-mock.ts, invented people on invented accounts) at the
// fixed clock, the conversation Enter opens recorded as its effect, the bar
// item rendered the same way with its popover and the conversation over it,
// and Now Playing on the mock's web player with its synced lyrics.
// `bun run wisp/fixture.ts`, then `make shots EXT=wisp`.
import { writeFileSync } from "node:fs";
import { pinClock, settle, writeFixture } from "../.pal/app/scripts/fixture-kit.ts";
import type { View } from "../.pal/sdk/src/protocol.ts";

// Before the mock and the harness load: the mock dates its messages by the SDK's clock, read once at load.
pinClock();
const { ADA, FAMILY, TOKEN, WispMock, sessions } = await import("../test/wisp-mock.ts");
const { now } = await import("../.pal/sdk/src/clock.ts");
const { Host } = await import("../.pal/host/test/harness.ts");

const mock = new WispMock();
mock.playing = sessions(now());
const host = await Host.bundled({ settings: { wisp: { settings: { url: mock.url, token: TOKEN, read_on_open: false } } }, only: ["wisp"], timeout: 8000 });

try {
  const p = host.loaded().find((l) => l.extension === "wisp")!.palettes;
  const meta = (name: string) => p.find((x) => x.name === name)!;
  const items = await host.list("wisp", "inbox");
  const details = Object.fromEntries(await Promise.all(items.slice(0, 3).map(async (r) => [r.id, await host.detail("wisp", "inbox", r.id)])));
  const chat = await host.request<View>("view", { extension: "wisp", palette: "conversation", args: { id: ADA } });
  const playing = await host.request<View>("view", { extension: "wisp", palette: "now-playing", args: { session: "7:tab" } });
  const fixture = {
    palettes: {
      inbox: { title: meta("inbox").title, icon: meta("inbox").icon, live: true, placeholder: meta("inbox").placeholder, filters: meta("inbox").filters, items, details },
      "now-playing": { title: meta("now-playing").title, icon: meta("now-playing").icon, view: "view", tree: playing },
    },
    effects: { [`inbox/${ADA}:open`]: { view: chat } },
    shots: {
      "1-list": { palette: "inbox", keys: ["wait:300"], caption: "Every account's inbox in one list, under Wisp's sections: the picture, the last line, the unread count in the network's colour, a To do that is due" },
      "2-detail": { palette: "inbox", keys: ["down", "down", "down", "cmd+i", "wait:400"], caption: "The pane: the latest messages of the conversation, its account and what is unread" },
      "3-conversation": { palette: "inbox", keys: ["down", "enter", "wait:400"], caption: "Enter opens the conversation: messages by day, the photo inline, a field that sends on Enter; cmd+t makes it a To do, cmd+e marks it done" },
      "4-actions": { palette: "inbox", keys: ["cmd+k", "wait:300"], caption: "⌘K on a conversation: read or unread, send a message, To do, tomorrow, waiting on them, done, open in Wisp" },
      "5-now-playing": { palette: "now-playing", keys: ["wait:400"], raw: true, caption: "Now playing: the web player's track with its cover and the synced lyrics around the line playing" },
    },
  };
  const hosts = { hosts: { [mock.url]: "https://wisp.example" } };
  writeFixture("wisp", await settle(fixture, hosts));
  console.log(`wisp.json: ${items.length} conversations`);

  const item = await host.render("wisp", "inbox", { reason: "cli" });
  const view = (item.menu as { view: View }).view;
  const popChat = await host.request<View>("view", { extension: "wisp", palette: "conversation", args: { id: FAMILY }, compact: true });
  const bar = {
    key: "wisp/inbox",
    title: "Inbox",
    item: { ...item, menu: { view } },
    states: [{ id: "conversation", item: { menu: { view: popChat } } }],
    shots: {
      "menubar": { target: "menubar", caption: "On the menu bar: each network's glyph with its unread count, the To dos that are due" },
      "popover": { target: "menubar", popover: true, caption: "A click opens every inbox: unread first, then the To dos, then a line per read conversation, one chip per network with something unread; Enter opens, r replies, m marks read, t To do, e done" },
      "popover-conversation": { target: "menubar", popover: true, state: "conversation", caption: "A group conversation in the popover, each sender named, answered without opening pal" },
      "sketchybar": { target: "sketchybar", caption: "On sketchybar: the same counts, each network in its colour and the @ in red" },
    },
  };
  writeFileSync(new URL("../test/shots/bar-wisp.json", import.meta.url), JSON.stringify(await settle(bar, hosts)) + "\n");
  console.log(`bar-wisp.json: ${item.segments?.map((s) => s.text).join("/")}`);
} finally {
  host.kill();
  mock.stop();
}
