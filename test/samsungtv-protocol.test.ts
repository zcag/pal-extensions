// The Samsung TV extension's protocol layer: the pure pieces (the REST
// description as a 2024 QE75QN85D answers it, SOAP in and out, SSDP lines,
// the magic packet, the remote's messages, IP Control's answers) and the
// real driver against a stand-in TV on one local port: REST, UPnP, the
// remote websocket (plain ws, the same messages the TV's wss carries) and
// IP Control (plain http, the JSON-RPC the TV's https carries: the sound
// output, the input, the volume on a soundbar, the picture, a web page).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Server, ServerWebSocket } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeDriver as driverOf, type Wiring } from "../samsungtv/device.ts";
import { isSamsung, magicPacket, msearch, parseResponse } from "../samsungtv/protocol/net.ts";
import { appsMsg, imeText, keyMsg, parseApps, refusal, remoteUrl, textEndMsg, textMsg } from "../samsungtv/protocol/remote.ts";
import { currentOf, inputId, modeName, modeOf, parseSpeakers, result, Unpaired } from "../samsungtv/protocol/ipc.ts";
import { outputName } from "../samsungtv/remote.ts";
import { Shared } from "../samsungtv/protocol/shared.ts";
import { decodeEntities, parseInfo } from "../samsungtv/protocol/rest.ts";
import { envelope, fault, fields, hms, mediaOf, RC } from "../samsungtv/protocol/upnp.ts";
import type { ChangeEvent, Conn, Paired } from "../samsungtv/types.ts";

/** `/api/v2/` from the living-room TV, 2026-10-04 (trimmed). */
const INFO = {
  device: { FrameTVSupport: "false", OS: "Tizen", PowerState: "on", TokenAuthSupport: "true", duid: "uuid:32ed4ce1-0d5b-41e6-a3c1-dc1a43af0e94", ip: "192.168.1.31", modelName: "QE75QN85DBTXTK", name: "75&quot; Neo QLED", wifiMac: "F4:DD:06:41:3A:4C" },
  id: "uuid:32ed4ce1-0d5b-41e6-a3c1-dc1a43af0e94", name: "75&quot; Neo QLED", type: "Samsung SmartTV",
};

describe("rest", () => {
  test("names decode their entities", () => {
    expect(decodeEntities("75&quot; Neo QLED")).toBe('75" Neo QLED');
    expect(decodeEntities("A &amp; B &#39;x&#x27; &bogus;")).toBe("A & B 'x' &bogus;");
  });
  test("the description as Found", () => {
    expect(parseInfo("192.168.1.31", INFO)).toEqual({ id: "uuid:32ed4ce1-0d5b-41e6-a3c1-dc1a43af0e94", address: "192.168.1.31", power: "on", name: '75" Neo QLED', model: "QE75QN85DBTXTK", mac: "F4:DD:06:41:3A:4C", tokenAuth: true, frame: undefined });
    expect(parseInfo("x", { device: { ...INFO.device, PowerState: "standby", wifiMac: "none" } })).toMatchObject({ power: "standby", mac: undefined });
    expect(parseInfo("x", { nope: 1 })).toBeUndefined();
  });
});

describe("upnp", () => {
  test("an envelope carries InstanceID first and escapes its values", () => {
    const xml = envelope(RC, "SetVolume", { Channel: "Master", DesiredVolume: 12 });
    expect(xml).toContain(`<u:SetVolume xmlns:u="${RC}"><InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>12</DesiredVolume></u:SetVolume>`);
    expect(envelope(RC, "X", { A: "<&>" })).toContain("<A>&lt;&amp;&gt;</A>");
  });
  test("fields of a response, and a fault", () => {
    // The TV's own GetVolume answer, a newline before the closing tag included.
    const xml = `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:GetVolumeResponse xmlns:u="${RC}"><CurrentVolume>10</CurrentVolume>\n</u:GetVolumeResponse></s:Body></s:Envelope>`;
    expect(fields(xml)).toEqual({ CurrentVolume: "10" });
    expect(fault("<s:Fault><detail><UPnPError><errorCode>501</errorCode><errorDescription>Action Failed</errorDescription></UPnPError></detail></s:Fault>")).toBe("Action Failed");
  });
  test("what a DLNA sender plays, and nothing when nothing does", () => {
    expect(hms("0:00:00")).toBe(0);
    expect(hms("01:02:03.500")).toBe(3723);
    expect(hms("NOT_IMPLEMENTED")).toBeUndefined();
    // The living-room TV with nothing cast: NO_MEDIA_PRESENT.
    expect(mediaOf({ CurrentTransportState: "NO_MEDIA_PRESENT" }, { TrackURI: "", RelTime: "0:00:00", TrackDuration: "0:00:00" }, 1)).toBeUndefined();
    const meta = "&lt;DIDL-Lite&gt;&lt;item&gt;&lt;dc:title&gt;Harbour &amp;amp; Lights&lt;/dc:title&gt;&lt;/item&gt;&lt;/DIDL-Lite&gt;";
    const p = fields(`<u:GetPositionInfoResponse><TrackURI>http://x/a.mp4</TrackURI><TrackMetaData>${meta}</TrackMetaData><RelTime>0:01:05</RelTime><TrackDuration>0:42:00</TrackDuration></u:GetPositionInfoResponse>`);
    expect(mediaOf({ CurrentTransportState: "PAUSED_PLAYBACK" }, p, 7)).toEqual({ state: "paused", at: 7, url: "http://x/a.mp4", title: "Harbour & Lights", position: 65, duration: 2520 });
  });
});

describe("ip control", () => {
  test("answers: the result, the flat -32700 as unpaired, errors in words; the outputs and which one plays", () => {
    // The living-room TV, 2026-10-27.
    expect(result({ jsonrpc: "2.0", id: "1", result: { speakerSelect: "QSYM-RECEIVER", volume: 15 } }, "getTVStates")).toEqual({ speakerSelect: "QSYM-RECEIVER", volume: 15 });
    expect(() => result({ code: -32700, message: "Parse error" }, "getTVStates")).toThrow(Unpaired);
    expect(() => result({ jsonrpc: "2.0", error: { code: -32002, message: "Not offered" } }, "externalSpeakerControl")).toThrow("The TV refused externalSpeakerControl: Not offered");
    expect(() => result(undefined, "getTVStates")).toThrow("no answer");
    const outs = [{ id: "internal", name: "TV Speaker" }, ...parseSpeakers([{ deviceName: "Q-Symphony", deviceId: "QSYM-RECEIVER" }, { deviceName: "Q6C Series Soundbar(HDMI-eARC)", deviceId: "RCV-1" }])];
    expect(outs.map((o) => o.id)).toEqual(["internal", "QSYM-RECEIVER", "RCV-1"]);
    expect(parseSpeakers({})).toEqual([]);
    expect([currentOf("QSYM-RECEIVER", outs), currentOf("internal", outs), currentOf("external", outs), currentOf("external", outs.slice(0, 2)), currentOf(undefined, outs)]).toEqual(["QSYM-RECEIVER", "internal", undefined, "QSYM-RECEIVER", undefined]);
    // The chips' names: a soundbar is "Soundbar", unless two would read the same.
    expect(outs.map((o) => outputName(o, outs))).toEqual(["TV Speaker", "Q-Symphony", "Soundbar"]);
    expect(outputName({ name: "HW-Q600C Soundbar(HDMI-eARC)" }, [{ name: "HW-Q600C Soundbar(HDMI-eARC)" }, { name: "Soundbar(Bluetooth)" }])).toBe("HW-Q600C Soundbar");
    expect([inputId("HDMI1"), inputId("TV"), modeOf("StandardHDR"), modeName("FilmmakerMode")]).toEqual(["hdmi1", "tv", "Standard", "Filmmaker"]);
  });
});

describe("net", () => {
  test("an M-SEARCH, and which answers are a Samsung TV's", () => {
    expect(msearch("ssdp:all")).toBe('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ssdp:all\r\n\r\n');
    const h = parseResponse("HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.31:9197/dmr\r\nSERVER: SHP, UPnP/1.0, Samsung UPnP SDK/1.0\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n")!;
    expect(h.location).toBe("http://192.168.1.31:9197/dmr");
    expect(isSamsung(h)).toBe(true);
    // The Hue bridge on the same network.
    expect(isSamsung(parseResponse("HTTP/1.1 200 OK\r\nSERVER: Hue/1.0 UPnP/1.0 IpBridge/1.78.0\r\nST: upnp:rootdevice\r\n\r\n")!)).toBe(false);
    expect(parseResponse("NOTIFY * HTTP/1.1\r\n")).toBeUndefined();
  });
  test("the magic packet", () => {
    const p = magicPacket("F4:DD:06:41:3A:4C");
    expect(p.length).toBe(102);
    expect(p.subarray(0, 6)).toEqual(Buffer.alloc(6, 0xff));
    expect(p.subarray(96).toString("hex")).toBe("f4dd06413a4c");
    expect(() => magicPacket("nope")).toThrow("is not a MAC address");
  });
});

describe("remote messages", () => {
  test("the url names pal in base64 and carries the token", () => {
    expect(remoteUrl("192.168.1.31")).toBe("wss://192.168.1.31:8002/api/v2/channels/samsung.remote.control?name=cGFs");
    expect(remoteUrl("h", "123", { port: 9, secure: false })).toBe("ws://h:9/api/v2/channels/samsung.remote.control?name=cGFs&token=123");
  });
  test("keys and text", () => {
    expect(keyMsg("KEY_UP")).toEqual({ method: "ms.remote.control", params: { Cmd: "Click", DataOfCmd: "KEY_UP", Option: "false", TypeOfRemote: "SendRemoteKey" } });
    expect(keyMsg("KEY_POWER", "Press").params.Cmd).toBe("Press");
    expect(textMsg("şey 1")).toEqual({ method: "ms.remote.control", params: { Cmd: Buffer.from("şey 1").toString("base64"), DataOfCmd: "base64", TypeOfRemote: "SendInputString" } });
    expect(textEndMsg()).toEqual({ method: "ms.remote.control", params: { TypeOfRemote: "SendInputEnd" } });
    expect(appsMsg()).toEqual({ method: "ms.channel.emit", params: { event: "ed.installedApp.get", to: "host" } });
  });
  test("apps, keyboard text, refusals", () => {
    expect(parseApps({ data: [{ appId: "111299001912", app_type: 2, icon: "/opt/yt.png", name: "YouTube" }, { name: "no id" }] })).toEqual([{ id: "111299001912", name: "YouTube", type: 2, icon: "/opt/yt.png" }]);
    expect(parseApps(undefined)).toEqual([]);
    expect(imeText(Buffer.from("merhaba").toString("base64"))).toBe("merhaba");
    expect(imeText("plain text")).toBe("plain text");
    expect(refusal("ms.channel.unauthorized")).toContain("Deny was pressed");
    expect(refusal("ms.channel.timeOut")).toBe("No one pressed Allow on the TV in time");
  });
});

// ---- the driver against a stand-in TV ---------------------------------------------------------------

type Tv = {
  power: "on" | "standby";
  volume: number;
  muted: boolean;
  /** Installed apps by id, with whether each is in front. */
  apps: Record<string, { name: string; visible: boolean }>;
  /** What the remote's connect answers: a token, or a refusal event. */
  answer: { token: string } | { refuse: string } | "silent";
  installed: unknown[];
  got: any[];
  soap: string[];
  sockets: Set<ServerWebSocket<unknown>>;
  /** The most app reads that were open at one time. */
  appsAtOnce: number;
  urls: string[];
  /** IP Control: the token Allow hands out and knows, the external outputs, the one in use, the input, the picture, whether it takes an input straight, every call. */
  ipc: { token: string; speakers: { deviceName: string; deviceId: string }[]; speaker: string; input: string; mode: string; contrast: number; direct: boolean; calls: any[] };
  /** UPnP refuses SetVolume, as with the sound on a soundbar. */
  upnpFixed?: boolean;
  onKey?: (code: string) => void;
};

let server: Server<unknown> | undefined;
let conn: Conn | undefined;
let stateDir = "";
beforeEach(() => { stateDir = mkdtempSync(join(tmpdir(), "samsungtv-")); });
const makeDriver = (w: Wiring) => driverOf({ stateDir, ...w });
const shared = () => new Shared(INFO.device.duid, stateDir);
afterEach(async () => { rmSync(stateDir, { recursive: true, force: true }); await conn?.close(); conn = undefined; server?.stop(true); server = undefined; });

function standIn(): { tv: Tv; port: number } {
  const tv: Tv = { power: "on", volume: 10, muted: false, apps: { "111299001912": { name: "YouTube", visible: false } }, answer: { token: "t-1" }, installed: [], got: [], soap: [], sockets: new Set(), urls: [], appsAtOnce: 0,
    ipc: { token: "ipc-1", speakers: [{ deviceName: "Q-Symphony", deviceId: "QSYM-RECEIVER" }, { deviceName: "Soundbar(HDMI-eARC)", deviceId: "RCV-1" }], speaker: "QSYM-RECEIVER", input: "HDMI1", mode: "FilmmakerMode", contrast: 40, direct: true, calls: [] } };
  let reading = 0;
  server = Bun.serve({
    port: 0,
    async fetch(req, srv) {
      const u = new URL(req.url);
      if (u.pathname.startsWith("/api/v2/channels/")) { tv.urls.push(u.search); return srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 }); }
      if (u.pathname === "/" && req.method === "POST") {
        const j: any = await req.json(), p = j.params ?? {}, ok = (r: unknown) => Response.json({ jsonrpc: "2.0", id: String(j.id), result: r });
        tv.ipc.calls.push({ method: j.method, ...p, accept: req.headers.get("accept") });
        if (j.method === "createAccessToken") return ok({ AccessToken: tv.ipc.token });
        if (p.AccessToken !== tv.ipc.token) return Response.json({ code: -32700, message: "Parse error" });
        const failed = () => Response.json({ jsonrpc: "2.0", id: String(j.id), error: { code: -32002, message: "Failed" } });
        if (j.method === "getTVStates") return ok({ speakerSelect: tv.ipc.speaker, volume: tv.volume, mute: "muteOff", inputSource: tv.ipc.input, pictureMode: tv.ipc.mode });
        if (j.method === "speakerSelectControl" && p.speakerSelect) { tv.ipc.speaker = "internal"; return ok({}); }
        if (j.method === "externalSpeakerControl" && p.deviceId) { tv.ipc.speaker = p.deviceId; return ok({}); }
        if (j.method === "externalSpeakerControl") return ok(tv.ipc.speakers);
        if (j.method === "powerControl") return ok({ power: tv.power === "on" ? "powerOn" : "powerOff" });
        if (j.method === "inputSourceControl" && p.inputSource) { if (!tv.ipc.direct) return failed(); tv.ipc.input = p.inputSource; return ok({}); }
        if (j.method === "directVolumeControl" && p.volume !== undefined) { tv.volume = p.volume; return ok({}); }
        if (j.method === "pictureModeControl") { if (p.pictureMode) tv.ipc.mode = p.pictureMode; return ok({ pictureMode: tv.ipc.mode }); }
        if (j.method === "getVideoStates") return ok({ contrast: tv.ipc.contrast, sharpness: 0, brightness: 0, color: 25, tint: 0 });
        if (j.method === "backlightControl") return ok({ backlight: 50 });
        if (j.method === "colorToneControl") return ok({ colorTone: "Warm2" });
        if (j.method === "contrastControl") { if (tv.ipc.mode === "Dynamic") return failed(); tv.ipc.contrast = p.contrast; return ok({}); }
        if (j.method === "directAccessControl") return ok({});
        return Response.json({ jsonrpc: "2.0", id: String(j.id), error: { code: -32601, message: "Method not found" } });
      }
      if (u.pathname === "/api/v2/") return Response.json({ ...INFO, device: { ...INFO.device, PowerState: tv.power } });
      const app = /^\/api\/v2\/applications\/(.+)$/.exec(u.pathname)?.[1];
      if (app) {
        tv.appsAtOnce = Math.max(tv.appsAtOnce, ++reading);
        await Bun.sleep(1);
        reading--;
        const a = tv.apps[decodeURIComponent(app)];
        if (!a) return Response.json({ code: 404 }, { status: 404 });
        if (req.method !== "GET") { tv.got.push({ rest: req.method, app }); return new Response("true"); }
        return Response.json({ id: app, name: a.name, running: a.visible, visible: a.visible, version: "1" });
      }
      if (u.pathname.startsWith("/upnp/control/")) {
        const body = await req.text(), action = /SOAPACTION: "?[^#]+#(\w+)/i.exec(`SOAPACTION: ${req.headers.get("soapaction")}`)?.[1] ?? "";
        tv.soap.push(action);
        const val = (k: string) => new RegExp(`<${k}>([^<]*)</${k}>`).exec(body)?.[1];
        let out = "";
        if (action === "GetVolume") out = `<CurrentVolume>${tv.volume}</CurrentVolume>`;
        else if (action === "GetMute") out = `<CurrentMute>${tv.muted ? 1 : 0}</CurrentMute>`;
        else if (action === "SetVolume" && tv.upnpFixed) return new Response("<s:Fault><detail><UPnPError><errorCode>501</errorCode><errorDescription>Action Failed</errorDescription></UPnPError></detail></s:Fault>", { status: 500 });
        else if (action === "SetVolume") tv.volume = Number(val("DesiredVolume"));
        else if (action === "SetMute") tv.muted = val("DesiredMute") === "1";
        else if (action === "GetTransportInfo") out = "<CurrentTransportState>NO_MEDIA_PRESENT</CurrentTransportState>";
        else if (action === "GetPositionInfo") out = "<TrackURI></TrackURI>";
        return new Response(`<s:Envelope><s:Body><u:${action}Response>${out}</u:${action}Response></s:Body></s:Envelope>`);
      }
      return new Response("?", { status: 404 });
    },
    websocket: {
      open(ws) {
        tv.sockets.add(ws);
        const a = tv.answer;
        if (a === "silent") return;
        ws.send(JSON.stringify("refuse" in a ? { event: a.refuse } : { event: "ms.channel.connect", data: { id: "x", token: a.token, clients: [] } }));
      },
      message(ws, m) {
        const j = JSON.parse(String(m));
        tv.got.push(j);
        if (j.params?.TypeOfRemote === "SendRemoteKey") tv.onKey?.(j.params.DataOfCmd);
        if (j.params?.DataOfCmd === "KEY_HDMI") tv.ipc.input = `HDMI${(Number(tv.ipc.input.slice(4)) % 4) + 1}`;
        if (j.params?.event === "ed.installedApp.get") ws.send(JSON.stringify({ event: "ed.installedApp.get", data: { data: tv.installed } }));
        if (j.params?.event === "ed.apps.icon") ws.send(JSON.stringify({ event: "ed.apps.icon", data: { iconPath: j.params.data.iconPath, imageBase64: Buffer.from("PNG").toString("base64") } }));
      },
      close(ws) { tv.sockets.delete(ws); },
    },
  });
  return { tv, port: server.port! };
}

const paired = (token = "t-1"): Paired => ({ id: INFO.device.duid, name: '75" Neo QLED', address: "127.0.0.1", model: "QE75QN85DBTXTK", token, pairedAt: 0 });
/** Every event the connection told, collected; `until` waits for a condition on the stand-in (real I/O, polled quickly). */
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await Bun.sleep(5); expect(f()).toBe(true); };
const sends = (tv: Tv) => tv.got.filter((g) => g.method);

describe("the driver against a stand-in TV", () => {
  test("pairing: Allow hands the token over, Deny is said in words, the url carries no token", async () => {
    const { tv, port } = standIn();
    const d = makeDriver({ port, pollMs: 60_000 });
    const found = (await d.probe("127.0.0.1"))!;
    expect(found).toMatchObject({ name: '75" Neo QLED', power: "on", tokenAuth: true });
    expect(await (await d.pair(found)).token).toBe("t-1");
    expect(tv.urls).toEqual(["?name=cGFs"]);
    expect(shared().read()).toEqual({ token: "t-1", asked: false });
    tv.answer = { refuse: "ms.channel.unauthorized" };
    await expect((await d.pair(found)).token).rejects.toThrow("Deny was pressed");
  });

  test("connected: state from REST and UPnP, keys and text on the socket, a new token told", async () => {
    const { tv, port } = standIn();
    tv.answer = { token: "t-2" };
    const d = makeDriver({ port, pollMs: 60_000 });
    const events: ChangeEvent[] = [];
    const c = (conn = await d.connect(paired()));
    c.on((e) => events.push(e));
    await c.openRemote();
    expect(tv.urls.at(-1)).toBe("?name=cGFs&token=t-1");
    expect([c.power(), c.volume(), c.muted(), c.media()]).toEqual(["on", 10, false, undefined]);
    await c.key("up");
    await c.type("ab", true);
    await c.setInput("hdmi");
    await until(() => sends(tv).length === 4);
    expect(sends(tv).map((g) => g.params.DataOfCmd ?? g.params.TypeOfRemote)).toEqual(["KEY_UP", "base64", "SendInputEnd", "KEY_HDMI"]);
    await c.setVolume(23);
    await c.setMuted(true);
    expect([tv.volume, tv.muted, c.volume(), c.muted()]).toEqual([23, true, 23, true]);
    expect(events.filter((e) => e.kind === "volume").length).toBe(2);
  });

  test("the token the TV gives on connect is the connection's, so it can be stored", async () => {
    const { tv, port } = standIn();
    tv.answer = { token: "t-new" };
    const c = (conn = await makeDriver({ port, pollMs: 60_000 }).connect(paired("t-old")));
    await c.openRemote();
    expect(tv.urls.at(-1)).toBe("?name=cGFs&token=t-old");
    expect(c.token).toBe("t-new");
  });

  test("the keyboard opening, its text, and closing", async () => {
    const { tv, port } = standIn();
    const c = (conn = await makeDriver({ port, pollMs: 60_000 }).connect(paired()));
    await c.openRemote();
    await until(() => tv.sockets.size === 1);
    const ws = [...tv.sockets][0];
    ws.send(JSON.stringify({ event: "ms.remote.imeStart" }));
    await until(() => c.keyboard().open);
    ws.send(JSON.stringify({ event: "ms.remote.imeUpdate", data: Buffer.from("film").toString("base64") }));
    await until(() => c.keyboard().text === "film");
    ws.send(JSON.stringify({ event: "ms.remote.imeEnd" }));
    await until(() => !c.keyboard().open);
  });

  test("apps: the TV's list when it gives one, else the catalog over REST; launch over REST, and the icon", async () => {
    const { tv, port } = standIn();
    const c = (conn = await makeDriver({ port, pollMs: 60_000 }).connect(paired()));
    await c.openRemote();
    // A 2024 TV may answer installedApp.get with nothing: YouTube is found by its catalog id.
    expect(await c.apps()).toEqual([{ id: "111299001912", name: "YouTube" }]);
    tv.installed = [{ appId: "3201606009684", name: "Spotify", app_type: 4, icon: "/i/sp.png" }];
    const apps = await c.apps();
    expect(apps).toEqual([{ id: "3201606009684", name: "Spotify", type: 4, icon: "/i/sp.png" }]);
    expect(Buffer.from((await c.icon(apps[0]))!).toString()).toBe("PNG");
    tv.apps["3201606009684"] = { name: "Spotify", visible: false };
    await c.launch("3201606009684");
    await c.quit("3201606009684");
    // Launched over REST, as the TV opens it; closed the same way.
    await until(() => tv.got.some((g) => g.rest === "POST" && g.app === "3201606009684") && tv.got.some((g) => g.rest === "DELETE"));
    expect(tv.got.some((g) => g.params?.event === "ed.apps.launch")).toBe(false);
  });

  test("a TV that forgot the token asks once, when a key is pressed: not by the poll, nor by more keys, whatever ended its prompt; pairing asks again", async () => {
    for (const ends of ["denied", "dropped"] as const) {
      const { tv, port } = standIn();
      shared().write({});
      tv.answer = ends === "denied" ? { refuse: "ms.channel.unauthorized" } : "silent";
      const d = makeDriver({ port, pollMs: 10, silentMs: 20 });
      const c = (conn = await d.connect(paired("t-old")));
      await Bun.sleep(50);
      expect(tv.urls).toEqual([]);
      const key = c.key("up").then(() => "sent", (e) => String(e));
      if (ends === "dropped") {
        await until(() => shared().read().asked === true && tv.sockets.size === 1);
        for (const ws of tv.sockets) ws.close();
      }
      expect(await key).not.toBe("sent");
      await expect(c.key("up")).rejects.toThrow("run Set Up Samsung TV");
      await Bun.sleep(50);
      expect(tv.urls.length).toBe(1);
      tv.answer = { token: "t-new" };
      expect(await (await d.pair((await d.probe("127.0.0.1"))!)).token).toBe("t-new");
      await c.key("up");
      await until(() => sends(tv).length === 1);
      expect([tv.urls.length, tv.urls.at(-1), c.token]).toEqual([3, "?name=cGFs&token=t-new", "t-new"]);
      await c.close(); server!.stop(true);
    }
  });

  test("a remote the TV closed stays closed until it is used, and the poll asks after apps one at a time", async () => {
    const { tv, port } = standIn();
    tv.apps["3201606009684"] = { name: "Spotify", visible: true };
    const c = (conn = await makeDriver({ port, pollMs: 10 }).connect(paired()));
    await c.key("up");
    await until(() => tv.sockets.size === 1);
    for (const ws of tv.sockets) ws.close();
    await until(() => !c.remoteUp && c.foreground()?.id === "3201606009684");
    await Bun.sleep(50);
    expect([tv.urls.length, tv.appsAtOnce]).toEqual([1, 1]);
    await c.key("up");
    expect(tv.urls.length).toBe(2);
  });

  test("one app asks at a time: the prompt another app put up is waited for and counts, answered or not", async () => {
    const { tv, port } = standIn();
    const d = makeDriver({ port, pollMs: 60_000 }), found = (await d.probe("127.0.0.1"))!;
    for (const [left, token] of [[{ token: "t-other" }, "t-1"], [{ asked: true }, undefined]] as const) {
      tv.urls.length = 0;
      const unlock = shared().lock()!;
      const got = (await d.pair(found)).token.catch((e) => String(e));
      await Bun.sleep(30);
      expect(tv.urls).toEqual([]);
      shared().write(left);
      unlock();
      if (token) { expect(await got).toBe(token); expect(tv.urls).toEqual(["?name=cGFs&token=t-other"]); }
      else { expect(await got).toContain("No one pressed Allow"); expect(tv.urls).toEqual([]); }
    }
  });

  test("standby: nothing read but power, no remote until asked; turning on presses Power on the socket, and the sound outputs are read", async () => {
    const { tv, port } = standIn();
    tv.power = "standby";
    const c = (conn = await makeDriver({ port, pollMs: 60_000 }).connect({ ...paired(), ipcToken: "ipc-1" }));
    expect([c.power(), c.remoteUp, c.volume()]).toEqual(["standby", false, undefined]);
    expect(tv.urls).toEqual([]);
    expect(tv.soap).toEqual([]);
    expect(tv.ipc.calls).toEqual([]);
    await c.turnOff();
    expect(sends(tv)).toEqual([]);
    // The stand-in wakes on KEY_POWER; no MAC is paired, so no Wake-on-LAN goes out.
    tv.onKey = (code) => { if (code === "KEY_POWER") tv.power = "on"; };
    await c.turnOn();
    expect(c.power()).toBe("on");
    expect(sends(tv).map((g) => g.params.DataOfCmd)).toEqual(["KEY_POWER"]);
    await until(() => c.sound()?.current === "QSYM-RECEIVER");
  });

  test("a soundbar that comes up after the TV joins the outputs from the poll", async () => {
    const { tv, port } = standIn();
    tv.ipc.speakers = []; tv.ipc.speaker = "internal";
    const c = (conn = await makeDriver({ port, pollMs: 20 }).connect({ ...paired(), ipcToken: "ipc-1" }));
    await until(() => c.sound()?.current === "internal");
    expect(c.sound()?.outputs.map((o) => o.id)).toEqual(["internal"]);
    tv.ipc.speakers = [{ deviceName: "Q-Symphony", deviceId: "QSYM-RECEIVER" }]; tv.ipc.speaker = "QSYM-RECEIVER";
    await until(() => c.sound()?.current === "QSYM-RECEIVER");
    expect(c.sound()?.outputs.map((o) => o.name)).toEqual(["TV Speaker", "Q-Symphony"]);
  });

  test("sound control: IP Control's token, the outputs and the one in use, a switch read back; a token the TV forgot is dropped and said", async () => {
    const { tv, port } = standIn();
    const d = makeDriver({ port, pollMs: 60_000, stepMs: 5 });
    expect(await (await d.pairSound({ address: "127.0.0.1", name: "TV" })).token).toBe("ipc-1");
    expect(tv.ipc.calls[0]).toEqual({ method: "createAccessToken", accept: "application/json" });
    const c = (conn = await d.connect(paired()));
    const events: ChangeEvent[] = [];
    c.on((e) => events.push(e));
    await c.readSound();
    expect(c.sound()).toBeUndefined();
    c.setIpcToken("ipc-1");
    await c.readSound();
    expect(c.sound()).toEqual({ outputs: [{ id: "internal", name: "TV Speaker" }, { id: "QSYM-RECEIVER", name: "Q-Symphony" }, { id: "RCV-1", name: "Soundbar(HDMI-eARC)" }], current: "QSYM-RECEIVER" });
    await c.setSoundOutput("RCV-1");
    expect(tv.ipc.calls.find((x) => x.deviceId)).toMatchObject({ method: "externalSpeakerControl", AccessToken: "ipc-1", deviceName: "Soundbar(HDMI-eARC)", deviceId: "RCV-1" });
    expect(c.sound()?.current).toBe("RCV-1");
    await c.setSoundOutput("internal");
    expect(tv.ipc.calls.find((x) => x.speakerSelect)).toMatchObject({ method: "speakerSelectControl", speakerSelect: "Internal" });
    expect(c.sound()?.current).toBe("internal");
    // Reconnect: to the TV's speakers, then back to the output it was on, each read back.
    await c.setSoundOutput("QSYM-RECEIVER");
    const before = tv.ipc.calls.length;
    await c.reconnectSound();
    expect(tv.ipc.calls.slice(before).filter((x) => x.speakerSelect || x.deviceId).map((x) => x.speakerSelect ?? x.deviceId)).toEqual(["Internal", "QSYM-RECEIVER"]);
    expect(c.sound()?.current).toBe("QSYM-RECEIVER");
    // The ports, the one on screen read; straight to one, and Next HDMI stepped to one when the TV refuses that.
    expect(c.inputs().map((i) => i.id)).toEqual(["hdmi1", "hdmi2", "hdmi3", "hdmi4", "tv"]);
    expect(await c.setInput("hdmi3")).toBe("direct");
    expect([tv.ipc.input, c.input()]).toEqual(["HDMI3", "hdmi3"]);
    tv.ipc.direct = false;
    const d2 = (conn = await d.connect({ ...paired(), ipcToken: "ipc-1" }));
    await c.close();
    expect(await d2.setInput("hdmi2")).toBe("stepped");
    expect([tv.ipc.input, d2.input(), sends(tv).filter((g) => g.params?.DataOfCmd === "KEY_HDMI").length]).toEqual(["HDMI2", "hdmi2", 3]);
    // The volume on the soundbar: UPnP refuses a level there, IP Control takes it.
    tv.upnpFixed = true;
    await d2.setVolume(18);
    expect([tv.volume, d2.volume(), d2.levelSettable()]).toEqual([18, 18, true]);
    // The picture: read whole, the mode switched and read back, a value the mode refuses in words.
    await d2.readPicture();
    expect(d2.picture()).toEqual({ mode: "FilmmakerMode", values: { backlight: 50, contrast: 40, brightness: 0, sharpness: 0, color: 25, tint: 0 }, tone: "Warm2" });
    await d2.setPicture("contrast", 41);
    expect(tv.ipc.contrast).toBe(41);
    await d2.setPictureMode("Dynamic");
    expect(modeOf(d2.picture()?.mode)).toBe("Dynamic");
    await expect(d2.setPicture("contrast", 30)).rejects.toThrow("The TV refused contrastControl");
    await d2.openUrl("https://example.com");
    expect(tv.ipc.calls.at(-1)).toMatchObject({ method: "directAccessControl", applicationName: "webBrowser", url: "https://example.com" });
    const lost: ChangeEvent[] = [];
    d2.on((e) => lost.push(e));
    tv.ipc.token = "ipc-2";
    await expect(d2.readSound()).rejects.toThrow("pair it again");
    expect([d2.ipcToken, d2.sound(), d2.input(), d2.picture(), lost.at(-1)]).toEqual([undefined, undefined, undefined, undefined, { kind: "ipcLost" }]);
  });

  test("a TV that does not answer is not connected to, nor paired for sound", async () => {
    const { port } = standIn();
    server!.stop(true);
    await expect(makeDriver({ port, pollMs: 60_000 }).connect(paired())).rejects.toThrow("does not answer");
    // Nothing on IP Control's port is a TV with IP Remote off.
    await expect((await makeDriver({ port }).pairSound({ address: "127.0.0.1", name: "TV" })).token).rejects.toThrow("IP Remote is off");
  });
});
