/** Pipeline-fix configuration: env-driven timeouts/model limits, attempt markers in comments, and the fix prompt. */
import { getFreeOpencodeModels } from "../opencode/models.ts";
import { cloudModel } from "./review-models.ts";

export const DEFAULT_MAX_ATTEMPTS = 3, DEFAULT_FIX_TIMEOUT = 1200, DEFAULT_FREE_TIMEOUT = 600;
export const MANUAL_PIPELINE_LABEL = "needs-manual-pipeline-fix";

const envInt = (name: string, def: number, min: number, zeroOk = false) => { const n = parseInt(process.env[name] || "", 10); return Number.isNaN(n) ? def : Math.max(min, zeroOk ? n : n || def); };
export const fixTimeout = () => envInt("PIPELINE_FIX_TIMEOUT", DEFAULT_FIX_TIMEOUT, 60);
export const freeTimeout = () => envInt("PIPELINE_FIX_FREE_TIMEOUT", DEFAULT_FREE_TIMEOUT, 30);
/** Free opencode models (shuffled), followed by the cloud/auto fallback. */
export async function fixModels(): Promise<string[]> {
  const models = (await getFreeOpencodeModels()).slice(0, envInt("PIPELINE_FIX_MAX_FREE_MODELS", 2, 0, true));
  const cloud = cloudModel();
  if (!models.includes(cloud)) models.push(cloud);
  return models;
}
export const modelTimeout = (m: string) => (m === cloudModel() ? fixTimeout() : freeTimeout());
const MARKER_RE = /<!--\s*pipeline-fix\s+attempt=(\d+)\s+sha=([0-9a-fA-F]+)\s*-->/;
export const pipelineFixEnabled = () => ["1", "true", "yes", "on"].includes((process.env.PIPELINE_FIX_ENABLED ?? "").toLowerCase());
export function maxAttempts(): number { const n = parseInt(process.env.PIPELINE_FIX_MAX_ATTEMPTS ?? String(DEFAULT_MAX_ATTEMPTS), 10); return Number.isNaN(n) ? DEFAULT_MAX_ATTEMPTS : Math.max(1, n); }
export const buildMarker = (attempt: number, sha: string) => `<!-- pipeline-fix attempt=${attempt} sha=${sha} -->`;
/** [last_attempt, last_sha] from the most recent marker comment. */
export function readAttemptState(comments: { body?: string | null }[]): [number, string] {
  let attempt = 0, sha = "";
  for (const c of comments) { const m = MARKER_RE.exec(c.body ?? ""); if (m) { attempt = parseInt(m[1]!, 10); sha = m[2]!; } }
  return [attempt, sha];
}
/** Reasons of the earlier failed attempts (newest last), read back from the attempt comments so a retry does not repeat them. */
export function previousAttemptFailures(comments: { body?: string | null }[], limit = 3): string[] {
  const out: string[] = [];
  for (const c of comments) {
    const body = c.body ?? "";
    if (!MARKER_RE.test(body) || !body.includes("a tentativa falhou")) continue;
    const m = /\*\*Detalhes:\*\*\s*([\s\S]*?)\s*<!--/.exec(body);
    if (m?.[1]) out.push(m[1].replace(/\s+/g, " ").slice(0, 500));
  }
  return out.slice(-limit);
}
export function buildPrompt(errorLogs: string, failedChecks: string[], previous: string[] = []): string {
  return "You are an expert software engineer fixing a failing CI pipeline.\n" +
    `The following GitHub Actions checks are failing: ${failedChecks.join(", ") || "unknown checks"}.\n` +
    "Below are the error logs from the failed jobs.\n" +
    "Apply the MINIMAL, SAFE change to the source/config files in this repository so the\n" +
    "pipeline passes. Do not introduce unrelated changes, new features, or disable tests.\n" +
    "Do not bump or pin runner/image/tool versions (e.g. ubuntu-latest -> ubuntu-24.04)\n" +
    "unless the logs prove that exact version is the cause.\n" +
    "Rules that make a fix get rejected (it is validated, built and reviewed before the push):\n" +
    "- Never rewrite or shrink a whole file; edit only the lines the error points at. Do not touch .env*, lockfiles or generated files.\n" +
    "- If the failure is a coverage threshold, add focused tests for the uncovered lines; never lower the threshold or exclude files.\n" +
    "- Do not create new files unless the error is a missing file; reuse existing ones.\n" +
    "- Work fast: read the failing log, make the edit, run only the failing command once, then stop. You have a hard time limit and an unfinished edit is lost.\n" +
    "Edit the files directly in the working tree.\n\n" +
    (previous.length ? "Earlier attempts on this PR failed; do NOT repeat them:\n" + previous.map((p, i) => `${i + 1}. ${p}`).join("\n") + "\n\n" : "") +
    "Error logs:\n" + errorLogs;
}
