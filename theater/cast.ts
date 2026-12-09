// Where a Jellyfin item plays, and moving it there. The picker lists every
// session that takes remote control, plus two that are not open yet: the
// browser (Jellyfin web is opened, then told to play once its session
// joins) and the Apple TV's Jellyfin app (`jellyfin_tv_app`, opened by the
// Apple TV extension). The handoff starts the item there at the position
// (the saved one, or the live one of the session it moves from, which is
// paused first), checks it started (a client that ignored the position is
// sought to it; one that ignored the play is shown the item's page
// instead), then stops the session it moved from.
import { networkInterfaces } from "node:os";
import { ago, effects, extensions, hint, settings, tinted, toast, truncate, type Ctx, type Effect, type Item } from "@zcag/pal";
import { EXTENSION, GLYPH, log, runtime } from "./http.ts";
import { guard } from "./rows.ts";
import * as jf from "./jellyfin.ts";

export type Args = { item?: string; name?: string; from?: string; at?: number };
const APPLE_TV = "appletv", WEB_CLIENT = "Jellyfin Web";
const JOIN_MS = 25_000, START_MS = 12_000, POLL_MS = 1000;
/** A client more than this behind the asked position ignored it, and is sought there. */
const SLACK_TICKS = 30 * 1e7;

/** The Apple TV app setting: the client name its sessions carry ("Neptune"). */
export const tvApp = () => process.env.PAL_THEATER_JELLYFIN_TV_APP?.trim() ?? String(settings.get<Record<string, unknown>>(EXTENSION).jellyfin_tv_app ?? "").trim();
const controllable = (s: jf.JfSession) => s.SupportsRemoteControl !== false && !!s.DeviceName;
const isWeb = (s: jf.JfSession) => s.Client === WEB_CLIENT;
const isTv = (s: jf.JfSession, app = tvApp()) => !!app && !!s.Client?.toLowerCase().includes(app.toLowerCase());
const appleTvOn = () => extensions.list().then((l) => !!l?.some((e) => e.name === APPLE_TV && e.loaded), () => false);

/** A place to play: an open session, or the browser or the Apple TV app that is opened first. `key` is the same for a place whether it is open yet or not (the popover's chosen device survives the app opening). */
export type Target = { id: string; key: string; name: string; subtitle: string; session?: jf.JfSession; kind: "session" | "browser" | "tv" };
const keyOf = (s: jf.JfSession, app = tvApp()) => (isWeb(s) ? "browser" : isTv(s, app) ? "tv" : `dev:${s.DeviceName}`);

/** Every place to play, the sessions first; the browser and the Apple TV while no session of theirs is open. */
export async function targets(): Promise<Target[]> {
  const [all, tvOk] = await Promise.all([jf.sessions(true), appleTvOn()]);
  const app = tvApp();
  const out: Target[] = all.filter(controllable).map((s) => ({
    id: `session:${s.Id}`, key: keyOf(s, app), name: isWeb(s) ? "Browser" : s.DeviceName ?? s.Client ?? s.Id, session: s, kind: "session",
    subtitle: [s.Client, s.UserName, s.NowPlayingItem ? `playing ${truncate(s.NowPlayingItem.Name, 30)}` : s.LastActivityDate ? `active ${ago(s.LastActivityDate)}` : ""].filter(Boolean).join(" · "),
  }));
  if (!out.some((t) => t.key === "browser")) out.push({ id: "target:browser", key: "browser", name: "Browser", subtitle: "Opens Jellyfin here, then plays in it", kind: "browser" });
  if (app && tvOk && !out.some((t) => t.key === "tv")) out.push({ id: "target:tv", key: "tv", name: "Apple TV", subtitle: `Opens ${app} on it, then plays there`, kind: "tv" });
  return out;
}
export type Kind = "tv" | "phone" | "tablet" | "browser" | "computer";
export const KIND_GLYPH: Record<Kind, string> = { tv: "\u{f0502}", phone: "\u{f011c}", tablet: "\u{f04f6}", browser: GLYPH.web, computer: "\u{f0379}" };
const TV_CLIENTS = /tizen|webos|android ?tv|tvos|kodi|roku|fire ?tv|neptune|infuse|swiftfin.*tv/i;
/** What a place to play is, by its name and client, for its glyph. */
export function kindOf(t: Target): Kind {
  if (t.kind !== "session") return t.kind;
  const s = t.session!, all = `${s.DeviceName ?? ""} ${s.Client ?? ""}`;
  if (isTv(s) || TV_CLIENTS.test(all) || /\btv\b/i.test(all)) return "tv";
  if (/ipad|tablet/i.test(all)) return "tablet";
  if (/iphone|android|pixel|galaxy|phone|swiftfin|findroid/i.test(all)) return "phone";
  return isWeb(s) ? "browser" : "computer";
}

/** Whether the session is the Apple TV app's (its playback is the Apple TV extension's too). */
export const onAppleTv = (s: jf.JfSession) => isTv(s);

/** The browsers Jellyfin web's device name stands for, as the system's players name them. */
const BROWSER_APPS: Record<string, string[]> = {
  chrome: ["com.google.Chrome", "org.chromium.Chromium", "com.brave.Browser", "company.thebrowser.Browser"],
  safari: ["com.apple.Safari"], firefox: ["org.mozilla.firefox"], edge: ["com.microsoft.edgemac"],
};
const ALL_BROWSERS = [...new Set(Object.values(BROWSER_APPS).flat())];
const localAddresses = () => new Set(Object.values(networkInterfaces()).flat().map((a) => a?.address).filter(Boolean));
/** The system players a Jellyfin web session on this machine also shows as (its tab's media session): its browser's, or every browser's when the name is unknown. Elsewhere none. */
export function samePlayers(s: jf.JfSession): string[] {
  const ip = s.RemoteEndPoint?.replace(/^::ffff:/, "");
  if (!isWeb(s) || !ip || !localAddresses().has(ip)) return [];
  const name = (s.DeviceName ?? "").toLowerCase();
  return Object.entries(BROWSER_APPS).find(([k]) => name.startsWith(k))?.[1] ?? ALL_BROWSERS;
}

/** The picker: every place but the one moved from. */
export async function targetRows(ctx?: Ctx): Promise<Item[]> {
  const a = ctx?.args as Args | undefined;
  if (!a?.item) return [];
  return guard(async () => {
    const all = await targets();
    const fromKey = a.from && all.find((t) => t.session?.Id === a.from)?.key;
    const list = all.filter((t) => t.key !== fromKey);
    const it = a.from ? undefined : await jf.fresh(a.item!).catch(() => undefined);
    const resumeAt = a.from ? a.at ?? 0 : it?.UserData?.Played ? 0 : it?.UserData?.PlaybackPositionTicks ?? 0;
    const here = (t: Target) => (t.kind === "browser" ? "in the browser" : t.kind === "tv" ? "on the Apple TV" : "here");
    const rows = list.map((t): Item => ({
      id: t.id, name: t.name, subtitle: t.subtitle,
      icon: tinted(t.kind === "browser" ? GLYPH.web : GLYPH.cast, t.kind === "browser" ? "blue" : t.kind === "tv" ? "indigo" : "violet"),
      accessories: t.session?.NowPlayingItem ? [{ tag: "playing", color: "green" }] : [],
      actions: [
        { id: "play", title: resumeAt > 0 ? `${a.from ? "Continue" : "Resume"} ${here(t)} at ${runtime(resumeAt)}` : `Play ${here(t)}` },
        ...(resumeAt > 0 ? [{ id: "start", title: `Play ${here(t)} from the beginning`, shortcut: "cmd+enter" }] : []),
      ],
    }));
    return rows.length ? rows : [hint("none", "No device to play on", "A Jellyfin app has to be open and signed in somewhere (the TV, a phone, the web); this key's sessions are what shows here", { icon: GLYPH.cast })];
  });
}

export async function pick(id: string, action?: string, ctx?: Ctx): Promise<Effect | void> {
  const a = ctx?.args as Args | undefined;
  if (!a?.item || id.startsWith("hint:")) return;
  try { return { hud: await handoff(a, id, action === "start") }; } catch (e) { log(e); return toast("Could not play", (e as Error).message, "failure"); }
}

/** Plays `a.item` on the target `id` (a picker row's), the session `a.from` handing over at its live position; answers what the HUD says. */
export async function handoff(a: Args, id: string, fromStart: boolean): Promise<string> {
  const it = await jf.fresh(a.item!);
  let start = fromStart ? 0 : a.from ? a.at ?? 0 : it.UserData?.Played ? 0 : it.UserData?.PlaybackPositionTicks ?? 0;
  if (a.from) {
    await jf.control(a.from, "Pause").catch((e) => log("pause", e));
    const live = (await jf.sessions(true)).find((s) => s.Id === a.from);
    if (!fromStart && live?.NowPlayingItem?.Id === it.Id && live.PlayState?.PositionTicks) start = live.PlayState.PositionTicks;
  }
  const target = await reach(id);
  const where = target.DeviceName ?? target.Client ?? "the device";
  await jf.playOn(target.Id, it.Id, start || undefined);
  if (!(await started(target.Id, it.Id, start))) {
    await jf.display(target.Id, it).catch((e) => log("display", e));
    throw new Error(`${target.Client ?? where} did not take the play command; it shows ${it.Name} instead, play it there`);
  }
  if (a.from) await jf.control(a.from, "Stop").catch((e) => log("stop", e));
  return `Playing on ${where}`;
}

/** The session behind a picker row, opening the browser or the Apple TV app first when the row is one of those. */
async function reach(id: string): Promise<jf.JfSession> {
  if (id.startsWith("session:")) {
    const s = (await jf.sessions(true)).find((x) => x.Id === id.slice(8));
    if (!s) throw new Error("That device left Jellyfin");
    return s;
  }
  const app = tvApp();
  const want = id === "target:tv" ? (s: jf.JfSession) => isTv(s, app) : isWeb;
  await effects.run(id === "target:tv" ? { open: `pal://${APPLE_TV}/launch?app=${encodeURIComponent(app)}` } : { open: jf.jfHome() });
  for (const until = Date.now() + JOIN_MS; Date.now() < until; ) {
    const s = (await jf.sessions(true)).find((x) => want(x) && controllable(x));
    if (s) return s;
    await Bun.sleep(POLL_MS);
  }
  throw new Error(id === "target:tv" ? `${app} on the Apple TV did not join Jellyfin; open it there once and sign in` : "Jellyfin in the browser did not join; sign in there once");
}

/** Whether the session plays the item within `START_MS`; one that started short of `start` is sought there. */
async function started(session: string, item: string, start: number): Promise<boolean> {
  for (const until = Date.now() + START_MS; ; ) {
    const s = (await jf.sessions(true)).find((x) => x.Id === session);
    if (s?.NowPlayingItem?.Id === item) {
      if (start > SLACK_TICKS && (s.PlayState?.PositionTicks ?? 0) < start - SLACK_TICKS) await jf.seekTo(session, start / 1e7).catch((e) => log("seek", e));
      return true;
    }
    if (Date.now() >= until) return false;
    await Bun.sleep(POLL_MS);
  }
}
