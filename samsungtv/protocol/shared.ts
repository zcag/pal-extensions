// The TV knows one remote token per machine, whatever name a client gives:
// allowing one app takes the token from every other app there. So the apps of
// one machine share it, in `$XDG_STATE_HOME/samsungtv/<device id>.json`
// (Wisp's Samsung TV connector reads and writes the same file):
//
//   {"token": "12345678"}   the token the TV took last
//   {"asked": true}         the TV asked and no one has allowed it yet:
//                           only a person using a remote may ask again
//
// `<device id>.lock` is there while an app waits for the TV's answer, so two
// never ask at once; older than `STALE_MS`, its app is gone.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Refused, type Remote } from "./remote.ts";

export type SharedToken = { token?: string; asked?: boolean };
const STALE_MS = 45_000;
const stateDir = () => process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");

export class Shared {
  private base: string;
  constructor(id: string, dir = stateDir()) { this.base = join(dir, "samsungtv", id.toLowerCase().replace(/^uuid:/, "").replace(/[^a-z0-9-]+/g, "-")); }

  read(): SharedToken {
    try {
      const j = JSON.parse(readFileSync(`${this.base}.json`, "utf8"));
      return { token: typeof j?.token === "string" && j.token ? j.token : undefined, asked: j?.asked === true };
    } catch { return {}; }
  }
  /** Where no file can be kept there is no one to share with. */
  write(r: SharedToken): void {
    const now = this.read();
    if (now.token === r.token && !!now.asked === !!r.asked) return;
    const tmp = `${this.base}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(this.base), { recursive: true, mode: 0o700 });
      writeFileSync(tmp, JSON.stringify(r), { mode: 0o600 });
      renameSync(tmp, `${this.base}.json`);
    } catch { rmSync(tmp, { force: true }); }
  }
  /** What gives the lock back; undefined while another app waits for the TV's answer. */
  lock(): (() => void) | undefined {
    const p = `${this.base}.lock`;
    try { if (Date.now() - statSync(p).mtimeMs > STALE_MS) rmSync(p, { force: true }); } catch {}
    try {
      mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
      closeSync(openSync(p, "wx", 0o600));
      return () => rmSync(p, { force: true });
    } catch (e) { return (e as NodeJS.ErrnoException).code === "EEXIST" ? undefined : () => {}; }
  }
}

/** A TV that knows the token answers within this; one still silent is showing its Allow prompt (a token it forgot). */
const SILENT_MS = 5000;
const LOCK_POLL_MS = 200;
const NOT_ALLOWED = "The TV has not allowed pal: run Set Up Samsung TV, then press Allow on the TV";
const UNANSWERED = "No one pressed Allow on the TV in time";

/**
 * The remote opened with the machine's token (`own` without one), once no
 * other app here waits for the TV's answer; a prompt another app put up
 * counts for this one too. `token` is the one it is open with. `asking` is
 * called once the TV is silent long enough to be asking. From then on it is
 * marked as asked, whatever ends the prompt, until some app is allowed, and
 * only `ask` (a pairing) may put the prompt up again.
 *
 * Only a person's act may call this: the TV forgets tokens it just gave when
 * its remote service restarts, so anything that reconnects by itself puts
 * the prompt up again each time.
 */
export async function connectShared(shared: Shared, own: string | undefined, dial: (token?: string) => Promise<Remote>, o: { ask?: boolean; asking?: () => void; silentMs?: number } = {}): Promise<{ remote: Remote; token?: string }> {
  const silentMs = o.silentMs ?? SILENT_MS, began = Date.now();
  let unlock = shared.lock(), told = false;
  const tell = () => { if (!told) { told = true; o.asking?.(); } };
  if (!unlock) {
    while (!unlock) {
      await new Promise((r) => setTimeout(r, LOCK_POLL_MS));
      if (Date.now() - began > silentMs) tell();
      unlock = shared.lock();
    }
    if (shared.read().asked) { unlock(); throw new Refused(UNANSWERED); }
  }
  const known = shared.read();
  if (known.asked && !o.ask) { unlock(); throw new Refused(NOT_ALLOWED); }
  const token = known.token ?? own;
  const asked = () => shared.write({ asked: true });
  if (!token) { asked(); tell(); }
  const silent = setTimeout(() => { asked(); tell(); }, silentMs);
  try {
    const remote = await dial(token);
    const now = remote.token ?? token;
    if (now) shared.write({ token: now });
    return { remote, token: now };
  } catch (e) {
    if (e instanceof Refused) asked();
    throw e;
  } finally { clearTimeout(silent); unlock(); }
}
