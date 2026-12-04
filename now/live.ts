// The server's live view (`/api/v1/player/live`, server-sent events: the
// whole view on connect and again on every change). Listeners hear each
// view, and a failure (`error`) while the stream is down. A dropped stream
// reconnects after RETRY_MS; a wake, the network back or new settings
// reconnect at once (`restart`).
import { errorMessage } from "@zcag/pal";
import { base, conf, configured, live, log, type PlayerView } from "./api.ts";

const RETRY_MS = 10_000;

let abort: AbortController | undefined, identity = "", retry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<(v: PlayerView | undefined, error?: unknown) => void>();

export const listen = (f: (v: PlayerView | undefined, error?: unknown) => void) => { listeners.add(f); return () => listeners.delete(f); };
const emit = (v: PlayerView | undefined, error?: unknown) => { for (const f of listeners) { try { f(v, error); } catch (e) { log(`listener: ${errorMessage(e)}`); } } };

/** Connected for the server and token at hand: a no-op when it already is. */
export function start() {
  const id = `${base()}|${conf().token ?? ""}`;
  if (abort && id === identity) return;
  stop();
  if (!configured()) return;
  identity = id;
  connect((abort = new AbortController()));
}

async function connect(ctl: AbortController) {
  try {
    const r = await live(ctl.signal);
    if (!r.body) throw new Error("no body");
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += value;
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
        if (!data) continue;
        let v: PlayerView;
        try { v = JSON.parse(data) as PlayerView; } catch { continue; }
        emit(v);
      }
    }
    if (!ctl.signal.aborted) log("stream: closed by the server");
  } catch (e) {
    if (ctl.signal.aborted) return;
    log(`stream: ${errorMessage(e)}`);
    emit(undefined, e);
  }
  if (ctl.signal.aborted || abort !== ctl) return;
  retry = setTimeout(() => { if (abort === ctl) connect(ctl); }, RETRY_MS);
}

export function stop() {
  clearTimeout(retry);
  abort?.abort();
  abort = undefined;
  identity = "";
}

export const restart = () => { stop(); start(); };
