/**
 * Advisory PR code review through opencode on the cluster cloud/auto model. Clones the PR head, obtains a JSON verdict from the
 * real branch diff plus the repo, and on blocking findings asks the model for a patch, has it independently reviewed, then pushes.
 * Every failure degrades to no review or a waiver; it never throws into the run and never touches the merge path.
 */
import { rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GithubClient, PR } from "../../github/client.ts";
import { getLogger } from "../../utils/logger.ts";
import { run } from "../../utils/proc.ts";
import * as credentialGate from "./credential-gate.ts";
import * as evidence from "./pr-evidence.ts";
import * as flags from "./review-flags.ts";
import { validateFindings, visibleFromPr } from "./review-lines.ts";
import { reviewAttempts } from "../opencode/models.ts";
import { dedupeFindings } from "./review-grounding.ts";
import { deletedReferences } from "./review-regressions.ts";
import * as pkg from "./review-packages.ts";
import * as refine from "./review-refine.ts";
import * as sast from "./review-sast.ts";
import * as rv from "./review-verdict.ts";
import * as ws from "./review-workspace.ts";
import { ReviewInfraError } from "./review-errors.ts";
import { instructions } from "./review-prompt.ts";
import { jsonPrompt, withTrace } from "./review-fix.ts";
import { incompleteReason } from "./review-completeness.ts";
export { jsonPrompt, reviewFix, verifyPendingFix, type FixStatus } from "./review-fix.ts";

export { instructions };

const log = getLogger("review");
/** Only what the PR itself changes: a two-dot local diff would also carry the base branch's newer commits, reversed. */
async function prOnly(gh: GithubClient, pr: PR, sections: Record<string, string>): Promise<Record<string, string>> {
  try {
    const names = new Set(Object.keys(await refine.prSections(gh, pr)));
    const own = Object.fromEntries(Object.entries(sections).filter(([p]) => names.has(p)));
    return Object.keys(own).length ? own : sections;
  } catch { return sections; }
}
export type Reviewed = { verdict: rv.ReviewVerdict; sections: Record<string, string> };
const READ_TOOLS = new Set(["shell", "read", "glob", "grep", "list"]);
/** Log-only: a verdict without a skill call or a repo read is a quality signal, never a merge decision. */
function logUnread(pr: PR, v: rv.ReviewVerdict): void {
  const t = ws.lastTrace();
  const read = t?.tools.some((tool) => READ_TOOLS.has(tool)) ?? false;
  if (!v.skills_used.length && !read) log.warning(`review of PR #${pr.number}: no skill and no repo read in the trace (${v.model || "?"})`);
}
/** Linux caps one argv entry at 128 KiB and the prompt is one; bigger diffs get no inline retry. */
const MAX_INLINE_DIFF_BYTES = 90_000;
/**
 * The model reads the PR's branch diff in the clone; the harness keeps the diff only for grounding. An unfinished answer
 * gets one retry with the diff inline (some models answer without calling any tool), then the next attempt takes over.
 */
export async function reviewWithModels(gh: GithubClient, dir: string, pr: PR, candidates: string[], context = ""): Promise<Reviewed | null> {
  const full = await ws.localDiff(dir, pr.base.ref, 1e7);
  const sections = await prOnly(gh, pr, pkg.splitByFile(full));
  const rules = pkg.rulesText(pkg.loadRules(dir), Object.keys(sections));
  const prompt = `${instructions(pr)}\n${rules}${context}`;
  const diff = Object.values(sections).join("");
  const inline = diff && Buffer.byteLength(diff) <= MAX_INLINE_DIFF_BYTES ? jsonPrompt(pr, diff, rules + context) : "";
  for (const model of candidates) {
    for (const [text, diffInPrompt] of [[prompt, false], [inline, true]] as const) {
      if (!text) continue;
      ws.resetTrace();
      const out = await ws.runOpencode(dir, text, model, ws.reviewTimeout());
      const v = out ? rv.parseReview(out, model) : null;
      if (!v) break;
      const why = incompleteReason(v, ws.lastTrace(), diffInPrompt);
      if (!why) { const traced = withTrace(v); logUnread(pr, traced); return { verdict: traced, sections }; }
      log.warning(`review of PR #${pr.number}: unfinished answer discarded (${why}; ${model})`);
    }
  }
  return null;
}
/** Verifier: a separate opencode pass that never sees the reviewer's session, retried once. */
const asker = (dir: string, candidates: string[]) => async (prompt: string): Promise<string | null> => {
  for (const model of candidates) {
    const out = await ws.runOpencode(dir, prompt, model, ws.reviewTimeout());
    if (out) return out;
  }
  return null;
};
/** Ground and verify the merged verdict; the trace (harness/skills) stays the reviewer's, not the verifier's. */
async function refineClone(pr: PR, dir: string, r: Reviewed, candidates: string[]): Promise<rv.ReviewVerdict> {
  const { harness, skills_used, skills_checked } = r.verdict;
  const v = await refine.refine(pr, r.verdict, r.sections, refine.cloneReader(dir), asker(dir, candidates));
  return { ...v, harness, skills_used, skills_checked };
}
async function viaClone(gh: GithubClient, pr: PR, token: string): Promise<rv.ReviewVerdict | null> {
  const candidates = reviewAttempts();
  let tmp = "";
  try {
    tmp = mkdtempSync(join(tmpdir(), ws.REVIEW_PREFIX));
    let dir: string;
    try { dir = await ws.clonePrHead(pr, tmp, token, await refine.mergeBaseSha(gh, pr)); }
    catch (e) { throw new ReviewInfraError(ws.brief(String((e as Error)?.message ?? e))); }
    const found = await sast.prSastFindings(dir, pr.base.ref);
    const reviewed = await reviewWithModels(gh, dir, pr, candidates, sast.promptBlock(found));
    if (!reviewed) { log.warning(`review of PR #${pr.number}: no opencode model returned a usable verdict (${candidates.join(", ")})`); return sast.mergeSast(null, found); }
    let v = await refineClone(pr, dir, reviewed, candidates);
    const regressions = await deletedReferences(dir, reviewed.sections);
    if (regressions.length) {
      v = rv.decide({ ...v, findings: dedupeFindings([...v.findings, ...regressions]), summary: `${v.summary} Referência(s) a arquivo removido: ${regressions.length}.`.trim() }, 0);
    }
    return sast.mergeSast(v, found);
  } catch (e) {
    if (e instanceof ReviewInfraError) throw e;
    log.warning(`review of PR #${pr.number} failed: ${ws.brief(String((e as Error)?.message ?? e))}`); return null;
  } finally { if (tmp) rmSync(tmp, { recursive: true, force: true }); }
}
async function validated(gh: GithubClient, pr: PR, v: rv.ReviewVerdict | null) {
  if (!v || !v.findings.length) return v;
  try { return { ...v, findings: validateFindings(v.findings, await visibleFromPr(gh, pr)) }; } catch { return v; }
}
const DEPENDENCY_BOT = /^(dependabot|renovate)(\[bot\])?$/i;
function withEvidence(pr: PR, v: rv.ReviewVerdict | null) {
  if (!v) return null;
  if (DEPENDENCY_BOT.test(pr.user?.login ?? "")) return v; // a version bump has no screenshots to show
  const f = evidence.evidenceFinding(pr.body);
  return f ? { ...v, findings: [...v.findings, f] } : v;
}
/** Review verdict, or null when no model produced one; throws ReviewInfraError when the review could not even start. */
export async function runReview(gh: GithubClient, pr: PR): Promise<rv.ReviewVerdict | null> {
  ws.cleanupStaleReviewDirs();
  let scan: credentialGate.CredentialScan;
  try { scan = await credentialGate.prCredentialScan(gh, pr); }
  catch (e) {
    log.warning(`credential scan failed for PR #${pr.number}: ${(e as Error).name}`);
    return rv.mkVerdict({ verdict: rv.REQUEST_CHANGES, summary: "PR bloqueado: varredura de credenciais não pôde ser executada.",
      findings: [rv.mkFinding({ file: "(diff)", severity: "error", issue: "Varredura de credenciais falhou." })], model: credentialGate.MODEL_LABEL });
  }
  if (scan.block) { log.warning(`PR #${pr.number} blocked: possible credential in added lines`); return scan.block; }
  const token = process.env.GITHUB_TOKEN || process.env.GH_PAT || "";
  if (!token) throw new ReviewInfraError("GITHUB_TOKEN/GH_PAT ausente: sem token não há clone para revisar");
  const v = await ws.withReviewScope(() => viaClone(gh, pr, token));
  const known = new Set(v?.findings.map((f) => `${f.file}:${f.line}`));
  const fake = scan.warnings.filter((f) => !known.has(`${f.file}:${f.line}`)); // SAST often reports the same line
  const checked = withEvidence(pr, await validated(gh, pr, v && { ...v, findings: [...v.findings, ...fake] }));
  return checked ? rv.finalizeVerdict(checked, "error") : null;
}
