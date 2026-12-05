import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { JobStore } from "../src/queue/store.ts";
import { settingsFromEnv, type Settings } from "../src/config/settings.ts";

export const tmp = () => mkdtempSync(join(tmpdir(), "ga-"));
export function newStore(dir = tmp(), name = "queue.db") {
  const s = new JobStore(join(dir, name));
  s.initialize();
  return s;
}
export const getJob = (s: JobStore, id: string) => { const j = s.get(id); if (!j) throw new Error("no job"); return j; };
/** Cross-platform test helpers: PATH casing/separator and fake executables differ on Windows. */
import { chmodSync, writeFileSync } from "node:fs";

export const IS_WIN = process.platform === "win32";
/** The actual PATH-like key in this process env (`Path` on Windows, `PATH` elsewhere). */
export const pathEnvKey = () => Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
export const getPathEnv = (): string | undefined => process.env[pathEnvKey()];
export function setPathEnv(value: string): void {
  process.env.PATH = value;
  const k = pathEnvKey();
  if (k !== "PATH") process.env[k] = value;
}
export function restorePathEnv(saved: string | undefined): void {
  const k = pathEnvKey();
  if (saved === undefined) { delete process.env.PATH; delete process.env[k]; }
  else setPathEnv(saved);
}
/** Prepend `dir` to PATH with the platform separator. Returns the previous value for restorePathEnv. */
export function prependPath(dir: string): string | undefined {
  const prev = getPathEnv();
  setPathEnv(prev ? `${dir}${delimiter}${prev}` : dir);
  return prev;
}
/**
 * Write a fake executable: a shell script on Unix, a `.cmd` wrapper around a Bun
 * script on Windows (PATHEXT finds `.cmd`; Bun.which/spawn resolve it like a binary).
 * Returns the executable path to hand to `installFakeWhich`.
 */
export function fakeExecutable(dir: string, name: string, shBody: string, jsBody?: string): string {
  if (IS_WIN) {
    if (jsBody === undefined) throw new Error(`fakeExecutable(${name}): jsBody is required on Windows`);
    writeFileSync(join(dir, `${name}.js`), jsBody);
    const cmd = join(dir, `${name}.cmd`);
    writeFileSync(cmd, `@echo off\r\nbun "%~dp0${name}.js" %*\r\n`);
    return cmd;
  }
  const p = join(dir, name);
  writeFileSync(p, shBody);
  chmodSync(p, 0o755);
  return p;
}

/**
 * Bun.which caches PATH lookups per process (mutating process.env.PATH at runtime
 * does not change its answers on Windows), so PATH-only fakes are invisible to
 * code that resolves binaries through Bun.which. Point it at the fake instead.
 * Returns a restore function.
 */
let whichOrig: typeof Bun.which | null = null;
const whichMap: Record<string, string> = {};
export function installFakeWhich(map: Record<string, string>): () => void {
  if (!whichOrig) {
    whichOrig = Bun.which;
    const orig = whichOrig;
    (Bun as any).which = (cmd: string, ...rest: any[]) => whichMap[cmd] ?? (orig as any)(cmd, ...rest);
  }
  Object.assign(whichMap, map);
  return () => { for (const k of Object.keys(map)) delete whichMap[k]; };
}
/** Restore the real Bun.which and drop every installed fake (call from afterEach). */
export function resetFakeWhich(): void {
  if (whichOrig) { (Bun as any).which = whichOrig; whichOrig = null; }
  for (const k of Object.keys(whichMap)) delete whichMap[k];
}

export const testSettings = (over: Record<string, string | undefined> = {}): Promise<Settings> =>
  settingsFromEnv({ GITHUB_TOKEN: "t", FEATURES_FILE: "/nonexistent.toml", ...over });
