/** Queue triage: clusters blocked jobs by normalized error and suggests an operator action. */
import { connection } from "../queue/schema.ts";
import { JobStore } from "../queue/store.ts";
import { CATEGORIES, classifyError, normalizeError, redactError, type ErrorCategory } from "./triage-errors.ts";

export type TriageJob = {
  kind: string; key: string; repo: string | null; status: string; attempts: number; max_attempts: number;
  last_error: string | null; updated_at: number;
};
export type TriageCluster = {
  signature: string; category: ErrorCategory; label: string; action: string; retryable: boolean;
  count: number; repos: string[]; kinds: string[]; oldest_hours: number; example: string;
};
export type TriageReport = {
  generated_at: number; window_hours: number | null; total_jobs: number; blocked_jobs: number;
  blocked_rate: number; oldest_blocked_hours: number; clusters: TriageCluster[];
};
export const MAX_TRIAGE_ROWS = 5000;

type Bucket = { signature: string; category: ErrorCategory; count: number; repos: Set<string>; kinds: Set<string>; oldest: number; example: string };

const round1 = (n: number) => Math.round(n * 10) / 10;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export function buildTriage(blocked: TriageJob[], totalJobs: number, o: { now?: number; hours?: number | null } = {}): TriageReport {
  const now = o.now ?? Date.now() / 1000;
  const buckets = new Map<string, Bucket>();
  let oldest = 0;
  for (const job of blocked) {
    const example = redactError(job.last_error).slice(0, 200);
    const signature = normalizeError(job.last_error);
    const key = signature.toLowerCase();
    const age = Math.max(0, (now - job.updated_at) / 3600);
    oldest = Math.max(oldest, age);
    const b = buckets.get(key) ?? { signature, category: classifyError(example), count: 0, repos: new Set<string>(), kinds: new Set<string>(), oldest: 0, example };
    b.count++;
    b.oldest = Math.max(b.oldest, age);
    if (job.repo) b.repos.add(job.repo);
    if (job.kind) b.kinds.add(job.kind);
    buckets.set(key, b);
  }
  const clusters: TriageCluster[] = [...buckets.values()].map((b) => {
    const info = CATEGORIES[b.category];
    return {
      signature: b.signature, category: b.category, label: info.label, action: info.action, retryable: info.retryable,
      count: b.count, repos: [...b.repos].sort(), kinds: [...b.kinds].sort(), oldest_hours: round1(b.oldest), example: b.example,
    };
  }).sort((a, b) => b.count - a.count || b.oldest_hours - a.oldest_hours || a.signature.localeCompare(b.signature));
  const total = Math.max(0, totalJobs);
  return {
    generated_at: now, window_hours: o.hours ?? null, total_jobs: total, blocked_jobs: blocked.length,
    blocked_rate: total ? round4(blocked.length / total) : 0, oldest_blocked_hours: round1(oldest), clusters,
  };
}

export function triageStore(path: string, o: { hours?: number | null; now?: number; maxRows?: number } = {}): TriageReport {
  new JobStore(path).initialize();
  const db = connection(path);
  const now = o.now ?? Date.now() / 1000;
  const hours = o.hours ?? null;
  const cutoff = hours ? now - hours * 3600 : null;
  const maxRows = Math.max(1, Math.min(Math.trunc(o.maxRows ?? MAX_TRIAGE_ROWS) || MAX_TRIAGE_ROWS, MAX_TRIAGE_ROWS));
  const cols = "kind, key, repo, status, attempts, max_attempts, last_error, updated_at";
  const total = (cutoff === null
    ? db.query("SELECT COUNT(*) AS n FROM jobs").get()
    : db.query("SELECT COUNT(*) AS n FROM jobs WHERE updated_at >= ?").get(cutoff)) as { n: number };
  const rows = (cutoff === null
    ? db.query(`SELECT ${cols} FROM jobs WHERE status IN ('blocked','failed') ORDER BY updated_at DESC LIMIT ?`).all(maxRows)
    : db.query(`SELECT ${cols} FROM jobs WHERE status IN ('blocked','failed') AND updated_at >= ? ORDER BY updated_at DESC LIMIT ?`).all(cutoff, maxRows)) as TriageJob[];
  return buildTriage(rows, total.n, { now, hours });
}
