// Where a Jellyfin item plays, and moving it there. The picker lists every
// session that takes remote control, plus two that are not open yet: the
// browser (Jellyfin web is opened, then told to play once its session
// joins) and the Apple TV's Jellyfin app (`jellyfin_tv_app`, opened by the
// Apple TV extension). The handoff starts the item there at the position
// (the saved one, or the live one of the session it moves from, which is
// paused first), checks it started (a client that ignored the position is
// sought to it; one that ignored the play is shown the item's page
// instead), then stops the session it moved from.
import { ago, effects, extensions, hint, settings, tinted, toast, truncate, type Ctx, type Effect, type Item } from "@zcag/pal";
import { EXTENSION, GLYPH, log, runtime } from "./http.ts";
import { guard } from "./rows.ts";
import * as jf from "./jellyfin.ts";

type Args = { item?: string; name?: string; from?: string; at?: number };
const APPLE_TV = "appletv", WEB_CLIENT = "Jellyfin Web";
const JOIN_MS = 25_000, START_MS = 12_000, POLL_MS = 1000;
/** A client more than this behind the asked position ignored it, and is sought there. */
const SLACK_TICKS = 30 * 1e7;

/** The Apple TV app setting: the client name its sessions carry ("Neptune"). */
const tvApp = () => process.env.PAL_THEATER_JELLYFIN_TV_APP?.trim() ?? String(settings.get<Record<string, unknown>>(EXTENSION).jellyfin_tv_app ?? "").trim();
const controllable = (s: jf.JfSession) => s.SupportsRemoteControl !== false && !!s.DeviceName;
const isWeb = (s: jf.JfSession) => s.Client === WEB_CLIENT;
const isTv = (s: jf.JfSession, app = tvApp()) => !!app && !!s.Client?.toLowerCase().includes(app.toLowerCase());
const appleTvOn = () => extensions.list().then((l) => !!l?.some((e) => e.name === APPLE_TV && e.loaded), () => false);

/** The picker: the sessions first (the one moved from left out), then the browser and the Apple TV when no session of theirs is open. */
export async function targetRows(ctx?: Ctx): Promise<Item[]> {
  const a = ctx?.args as Args | undefined;
  if (!a?.item) return [];
  return guard(async () => {
    const [all, tvOk] = await Promise.all([jf.sessions(true), appleTvOn()]);
    const list = all.filter((s) => controllable(s) && s.Id !== a.from);
    const it = a.from ? undefined : await jf.fresh(a.item!).catch(() => undefined);
    const resumeAt = a.from ? a.at ?? 0 : it?.UserData?.Played ? 0 : it?.UserData?.PlaybackPositionTicks ?? 0;
    const acts = (here: string) => [
      { id: "play", title: resumeAt > 0 ? `${a.from ? "Continue" : "Resume"} ${here} at ${runtime(resumeAt)}` : `Play ${here}` },
      ...(resumeAt > 0 ? [{ id: "start", title: `Play ${here} from the beginning`, shortcut: "cmd+enter" }] : []),
    ];
    const rows: Item[] = list.map((s): Item => ({
      id: `session:${s.Id}`,
      name: s.DeviceName ?? s.Client ?? s.Id,
      subtitle: [s.Client, s.UserName, s.NowPlayingItem ? `playing ${truncate(s.NowPlayingItem.Name, 30)}` : s.LastActivityDate ? `active ${ago(s.LastActivityDate)}` : ""].filter(Boolean).join(" · "),
      icon: tinted(GLYPH.cast, "violet"),
      accessories: s.NowPlayingItem ? [{ tag: "playing", color: "green" }] : [],
      actions: acts("here"),
    }));
    const from = all.find((s) => s.Id === a.from);
    if (!list.some(isWeb) && !(from && isWeb(from))) rows.push({ id: "target:browser", name: "Browser", subtitle: "Opens Jellyfin here, then plays in it", icon: tinted(GLYPH.web, "blue"), actions: acts("in the browser") });
    const app = tvApp();
    if (app && tvOk && !list.some((s) => isTv(s, app)) && !(from && isTv(from, app))) rows.push({ id: "target:tv", name: "Apple TV", subtitle: `Opens ${app} on it, then plays there`, icon: tinted(GLYPH.cast, "indigo"), actions: acts("on the Apple TV") });
    return rows.length ? rows : [hint("none", "No device to play on", "A Jellyfin app has to be open and signed in somewhere (the TV, a phone, the web); this key's sessions are what shows here", { icon: GLYPH.cast })];
  });
}

export async function pick(id: string, action?: string, ctx?: Ctx): Promise<Effect | void> {
  const a = ctx?.args as Args | undefined;
  if (!a?.item || id.startsWith("hint:")) return;
  try { return { hud: await handoff(a, id, action === "start") }; } catch (e) { log(e); return toast("Could not play", (e as Error).message, "failure"); }
}

/** Plays `a.item` on the target row `id`; answers what the HUD says. */
async function handoff(a: Args, id: string, fromStart: boolean): Promise<string> {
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
