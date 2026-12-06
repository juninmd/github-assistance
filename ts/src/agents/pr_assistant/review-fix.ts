/** Review of an unpushed automatic fix: strict rules prompt, verdict mapping, and the pending-fix verifier. */
import type { GithubClient, PR } from "../../github/client.ts";
import { getLogger } from "../../utils/logger.ts";
import { run } from "../../utils/proc.ts";
import * as flags from "./review-flags.ts";
import { candidateModels } from "./review-models.ts";
import * as rv from "./review-verdict.ts";
import * as ws from "./review-workspace.ts";
import { instructions } from "./review-prompt.ts";

const log = getLogger("review");
const MAX_DIFF_CHARS = 12000;

/** Prompt for a diff that is not the PR's own (an unpushed fix): this one goes inline. */
export function jsonPrompt(pr: PR, diff: string, rules = ""): string {
  return `${instructions(pr, { diffOnly: true })}\n${rules}\nDiff:\n${diff}`;
}
export const withTrace = (v: rv.ReviewVerdict): rv.ReviewVerdict => {
  const t = ws.lastTrace();
  return t ? { ...v, harness: t.harness, skills_used: t.skills_used, skills_checked: t.structured } : v;
};
const FIX_REVIEW_RULES = "ATENÇÃO: o diff abaixo é uma CORREÇÃO AUTOMÁTICA ainda não enviada. Seja rigoroso: use " +
  "REQUEST_CHANGES se ela introduzir bug, regressão ou falha de segurança, alterar/desabilitar " +
  "testes para mascarar falhas, deixar código incompleto, ou fizer mais do que o necessário.\n\n";
export type FixStatus = "approved" | "rejected" | "unavailable";
/** Review an unpushed fix. */
export async function reviewFix(gh: GithubClient, dir: string, pr: PR, candidates: string[], diff?: string): Promise<[FixStatus, rv.ReviewVerdict | null]> {
  if (diff === undefined) diff = await ws.localDiff(dir, pr.base.ref, MAX_DIFF_CHARS, true);
  if (!diff.trim()) return ["rejected", null];
  const prompt = FIX_REVIEW_RULES + jsonPrompt(pr, diff.slice(0, MAX_DIFF_CHARS));
  for (const model of candidates) {
    ws.resetTrace();
    const out = await ws.runOpencode(dir, prompt, model, ws.reviewTimeout());
    const parsed = out ? rv.parseReview(out, model) : null;
    if (!parsed) continue;
    const fresh = withTrace(parsed);
    const blocking = rv.blocks(fresh, flags.gateMinSeverity());
    const onlyMinor = fresh.findings.length > 0 && !blocking;
    return [(rv.isApproved(fresh) || onlyMinor) && !blocking ? "approved" : "rejected", fresh];
  }
  return ["unavailable", null];
}
const findingsText = (v: rv.ReviewVerdict | null) => !v ? "fix review did not approve the change"
  : "fix review rejected the change:\n" + (v.findings.map((f) => `- ${f.file}:${f.line || "?"} (${f.severity}) ${f.issue}`).join("\n") || `- ${v.summary}`);
/** Independent review of the uncommitted changes in `dir` (incl. new files). */
export async function verifyPendingFix(gh: GithubClient, dir: string, pr: PR): Promise<[boolean, string]> {
  const candidates = await candidateModels();
  let status: FixStatus, checked: rv.ReviewVerdict | null = null;
  try {
    await run(["git", "add", "-N", "."], { cwd: dir, timeoutMs: 60_000 });
    const proc = await run(["git", "diff", "HEAD", "--unified=3"], { cwd: dir, timeoutMs: 60_000 });
    [status, checked] = await reviewFix(gh, dir, pr, candidates, proc.stdout || "");
  } catch (e) { status = "unavailable"; log.warning(`fix review error for PR #${pr.number}: ${(e as Error).name}`); }
  if (status === "approved") return [true, `fix review approved (${checked?.model || "opencode"})`];
  if (status === "unavailable") return flags.enabled("PIPELINE_FIX_REQUIRE_REVIEW", false)
    ? [false, "fix review unavailable (PIPELINE_FIX_REQUIRE_REVIEW is on)"] : [true, "fix review unavailable; deterministic checks only"];
  return [false, findingsText(checked)];
}
