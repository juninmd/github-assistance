/** Candidate opencode models for the advisory review: one random free model, then cloud/auto immediately. */
import { run } from "../../utils/proc.ts";
import { DEFAULT_CLOUD_MODEL, DEFAULT_FALLBACK_MODEL, cloudModel } from "../opencode/models.ts";

export { DEFAULT_CLOUD_MODEL, cloudModel };
// One free attempt by default: a free failure or timeout must hand over to cloud/auto right away, not spend the
// per-PR deadline on further free models. Raise it only when extra free attempts are worth the latency.
const DEFAULT_MAX_FREE = 1;
let cache: string[] | null = null;
export const resetModelCache = () => { cache = null; };

export const maxFree = () => { const n = parseInt(process.env.OPENCODE_REVIEW_MAX_FREE_MODELS || "", 10); return Number.isNaN(n) ? DEFAULT_MAX_FREE : Math.max(0, n); };
const shuffle = <T>(xs: T[]) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/** Free opencode models (`opencode/*-free`), shuffled so one is picked at random; fallback only when none is listed. */
export async function freeOpencodeModels(): Promise<string[]> {
  if (cache === null) {
    let free: string[] = [];
    try {
      const r = await run(["opencode", "models"], { timeoutMs: 25_000 });
      // Other providers also publish `-free` models, but they can require privacy/paid consent; keep the built-in tier.
      free = (r.stdout || "").split(/\r?\n/).map((m) => m.trim()).filter((m) => m.startsWith("opencode/") && m.endsWith("-free"));
    } catch { free = []; }
    cache = free.length ? shuffle(free) : [DEFAULT_FALLBACK_MODEL];
  }
  return [...cache];
}
// The free tier is an ACCOUNT-wide quota: one FreeUsageLimitError means every `-free` model will refuse until it resets.
const FREE_QUOTA_RE = /FreeUsageLimitError|Free usage limit reached/i;
const FREE_QUOTA_BACKOFF_MS = 60 * 60_000;
let freeExhaustedUntil = 0;
export const isFreeModel = (m: string) => m.endsWith("-free");
export const isFreeQuotaError = (text?: string | null) => !!text && FREE_QUOTA_RE.test(text);
export const markFreeExhausted = (now = Date.now()) => { freeExhaustedUntil = now + FREE_QUOTA_BACKOFF_MS; };
export const freeExhausted = (now = Date.now()) => now < freeExhaustedUntil;
export const resetFreeQuota = () => { freeExhaustedUntil = 0; };

// A free model that timed out is likely to time out again on the next PR: bench it for a while.
const SLOW_BACKOFF_MS = 60 * 60_000;
const slowUntil = new Map<string, number>();
const pruneSlow = (now: number) => { for (const [m, until] of slowUntil) if (now >= until) slowUntil.delete(m); };
export const markModelSlow = (model: string, now = Date.now()) => { pruneSlow(now); slowUntil.set(model, now + SLOW_BACKOFF_MS); };
export const isModelSlow = (model: string, now = Date.now()) => {
  const until = slowUntil.get(model) ?? 0;
  if (now >= until) { if (until) slowUntil.delete(model); return false; }
  return true;
};
export const resetSlowModels = () => slowUntil.clear();

/** Bounded free attempts with cloud/auto appended, so the paid fallback is always reachable (pure, no spawn). */
export function candidateOrder(free: string[], cloud: string, max = maxFree()): string[] {
  const models = free.slice(0, max);
  if (!models.includes(cloud)) models.push(cloud);
  return models;
}

/** The preferred free model first, then cloud/auto immediately; when the account free quota is spent, cloud/auto only. */
export async function candidateModels(): Promise<string[]> {
  const free = freeExhausted() ? [] : (await freeOpencodeModels()).filter((m) => !isModelSlow(m));
  return candidateOrder(free, cloudModel());
}
