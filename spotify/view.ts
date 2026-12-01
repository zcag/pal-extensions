// Spotify's Now Playing / lyrics view: the shared one
// (shared/now-playing/view.ts) with Spotify's profile, its statuses (how to
// sign in, that nothing plays, that Spotify is away) and their Enter, the
// lrclib search on a track without lyrics, Open in Spotify. Every control
// is offered, so no `can` is set.
import type { Action, View } from "@zcag/pal";
import { actions as sharedActions, render as sharedRender, type NowState as Shared, type Profile } from "../shared/now-playing/view.ts";
import type { Track } from "./api.ts";

export { NOW_VIEW, QUEUE_ROWS, clock, window, type Layout, type QueueTrack } from "../shared/now-playing/view.ts";

export type Status = { kind: "client_id" | "signed_out" | "nothing" | "no_device" | "offline" | "limited" | "error"; message?: string };
export type NowState = Omit<Shared, "track" | "status"> & { track?: Track; status?: Status };

/** What the view says instead of a track: how to sign in, that nothing plays, that Spotify is away. */
export const STATUS_TEXT: Record<Status["kind"], [string, string]> = {
  client_id: ["Client id is not set", "Settings › Extensions › Spotify: the README tells how to create the app at developer.spotify.com"],
  signed_out: ["Sign in to Spotify", "Enter opens Spotify in the browser; pal listens for the redirect"],
  nothing: ["Nothing playing", "Start something in Spotify on any device; Enter opens the app"],
  no_device: ["No active device", "Open Spotify on a device, or pick one with d"],
  offline: ["Spotify is unreachable", "Check the network; Enter tries again"],
  limited: ["Spotify rate limit reached", "Enter tries again"],
  error: ["Spotify did not answer", "Enter tries again"],
};

const SPOTIFY: Profile = {
  statusText: STATUS_TEXT,
  statusActions: (s) => {
    const first: Action = s.kind === "client_id" ? { id: "settings", title: "Open Settings" }
      : s.kind === "signed_out" ? { id: "signin", title: "Sign in to Spotify" }
      : s.kind === "nothing" ? { id: "open-app", title: "Open Spotify" }
      : { id: "retry", title: "Try again" };
    return [first, { id: "devices", title: "Devices", shortcut: "d" }];
  },
  missing: "No lyrics on lrclib",
  lrclib: true,
  open: "Open in Spotify",
};

/** Every action the view answers to; the first listed is Enter. */
export const actions = (st: NowState): Action[] => sharedActions(st, SPOTIFY);
export const render = (st: NowState): View => sharedRender(st, SPOTIFY);
