/**
 * Advisory PR code review: free opencode first, cluster cloud/auto fallback. Clones the PR head, obtains a JSON verdict from the
 * real branch diff plus the repo, and on blocking findings asks the model for a patch, has it independently reviewed, then pushes.
 * Every failure degrades to no review or a waiver; it never throws into the run and never touches the merge path.
 */
import { rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GithubClient, PR } from "../../github/client.ts";
import { getLogger } from "../../utils/logger.ts";
import { run } from "../../utils/proc.ts";
import { semanticMessage } from "../core/commit-message.ts";
import { buildOriginMetadata } from "../core/utils.ts";
import * as credentialGate from "./credential-gate.ts";
import * as evidence from "./pr-evidence.ts";
import { shouldAutofix } from "./review-authors.ts";
import * as flags from "./review-flags.ts";
import * as git from "./review-git.ts";
import { validateFindings, visibleFromPr } from "./review-lines.ts";
import { candidateModels } from "./review-models.ts";
import * as pkg from "./review-packages.ts";
import * as patch from "./review-patch.ts";
import * as refine from "./review-refine.ts";
import * as sast from "./review-sast.ts";
import * as rv from "./review-verdict.ts";
import * as ws from "./review-workspace.ts";
import { ReviewInfraError } from "./review-errors.ts";
import { instructions } from "./review-prompt.ts";

export { instructions };

const log = getLogger("review");
const MAX_DIFF_CHARS = 12000;

export const autofixEnabled = () => flags.enabled("REVIEW_AUTOFIX_ENABLED", true) && !flags.reviewDryRun();

/** Prompt for a diff that is not the PR's own (an unpushed fix): this one goes inline. */
export function jsonPrompt(pr: PR, diff: string, rules = ""): string {
  return `${instructions(pr, { diffOnly: true })}\n${rules}\nDiff:\n${diff}`;
}
export function fixInstructions(v: rv.ReviewVerdict): string {
  const findings = v.findings.map((f) => `- \`${f.file}\` (linha ${f.line || "?"}, ${f.severity}): ${f.issue}`).join("\n");
  return "Você é um engenheiro sênior. Corrija APENAS os problemas listados abaixo no repositório deste PR.\n" +
    "Use a ferramenta de edição para alterar os arquivos de verdade — não descreva a correção nem responda em texto.\n" +
    "Regras: mudanças mínimas e seguras; não refatore código não relacionado; não altere " +
    "testes para mascarar falhas, corrija a causa.\n\n" + `Problemas:\n${findings}\n`;
}
const withTrace = (v: rv.ReviewVerdict): rv.ReviewVerdict => {
  const t = ws.lastTrace();
  return t ? { ...v, harness: t.harness, skills_used: t.skills_used, skills_checked: t.structured } : v;
};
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
/** The model reads the PR's branch diff in the clone; the harness keeps the diff only for grounding. */
export async function reviewWithModels(gh: GithubClient, dir: string, pr: PR, candidates: string[], context = ""): Promise<Reviewed | null> {
  const full = await ws.localDiff(dir, pr.base.ref, 1e7);
  const sections = await prOnly(gh, pr, pkg.splitByFile(full));
  const rules = pkg.rulesText(pkg.loadRules(dir), Object.keys(sections));
  const prompt = `${instructions(pr)}\n${rules}${context}`;
  for (const model of candidates) {
    ws.resetTrace();
    const out = await ws.runOpencode(dir, prompt, model, ws.reviewTimeout());
    const v = out ? rv.parseReview(out, model) : null;
    if (v) { const traced = withTrace(v); logUnread(pr, traced); return { verdict: traced, sections }; }
  }
  return null;
}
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
async function pushIfVerified(gh: GithubClient, dir: string, pr: PR, v: rv.ReviewVerdict, candidates: string[], message: string): Promise<rv.ReviewVerdict | null> {
  const [status, checked] = await reviewFix(gh, dir, pr, candidates);
  if (status !== "approved" || !checked) {
    log.warning(`auto-fix for PR #${pr.number} rejected by verification; not pushed`);
    await git.discardChanges(dir);
    return null;
  }
  const [ok, sha] = await git.commitAndPush(dir, pr.head.ref, message);
  if (!ok) return null;
  return { ...v, verdict: rv.APPROVE, summary: checked.summary || v.summary, findings: checked.findings, model: checked.model || v.model,
    skills_used: [...new Set([...v.skills_used, ...checked.skills_used])], skills_checked: v.skills_checked || checked.skills_checked, fixed: true, commit: sha };
}
export async function applyFixes(gh: GithubClient, dir: string, pr: PR, v: rv.ReviewVerdict, candidates: string[]): Promise<rv.ReviewVerdict> {
  const message = semanticMessage("fix", "review", "aplica correções da revisão automática", buildOriginMetadata("pr_assistant", v.model || "opencode"));
  const last = candidates[candidates.length - 1]!;
  for (const model of new Set([v.model || last, last])) {
    const p = await patch.requestPatch(dir, v, model);
    if (p && (await patch.applyPatch(dir, p))) { const pushed = await pushIfVerified(gh, dir, pr, v, candidates, message); if (pushed) return pushed; }
  }
  await ws.runOpencode(dir, fixInstructions(v), last, ws.reviewTimeout());
  return (await pushIfVerified(gh, dir, pr, v, candidates, message)) ?? v;
}
/** Verifier: opencode (LiteLLM gateway), starting with a model other than the one that wrote the findings. */
const asker = (dir: string, candidates: string[], author: string) => async (prompt: string): Promise<string | null> => {
  for (const model of [...candidates.filter((m) => m !== author), author].filter(Boolean)) {
    const out = await ws.runOpencode(dir, prompt, model, ws.reviewTimeout());
    if (out) return out;
  }
  return null;
};
/** Ground and verify the merged verdict; the trace (harness/skills) stays the reviewer's, not the verifier's. */
async function refineClone(pr: PR, dir: string, r: Reviewed, candidates: string[]): Promise<rv.ReviewVerdict> {
  const { harness, skills_used, skills_checked } = r.verdict;
  const v = await refine.refine(pr, r.verdict, r.sections, refine.cloneReader(dir), asker(dir, candidates, r.verdict.model));
  return { ...v, harness, skills_used, skills_checked };
}
async function viaClone(gh: GithubClient, pr: PR, token: string): Promise<rv.ReviewVerdict | null> {
  const candidates = await candidateModels();
  const autofix = autofixEnabled() && shouldAutofix(pr.user?.login ?? "");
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
    if (!rv.isApproved(v) && v.findings.length && autofix) v = await applyFixes(gh, dir, pr, v, candidates);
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
  let leak: rv.ReviewVerdict | null;
  try { leak = credentialGate.credentialVerdict(await credentialGate.prAddedText(gh, pr)); }
  catch (e) {
    log.warning(`credential scan failed for PR #${pr.number}: ${(e as Error).name}`);
    return rv.mkVerdict({ verdict: rv.REQUEST_CHANGES, summary: "PR bloqueado: varredura de credenciais não pôde ser executada.",
      findings: [rv.mkFinding({ file: "(diff)", severity: "error", issue: "Varredura de credenciais falhou." })], model: credentialGate.MODEL_LABEL });
  }
  if (leak) { log.warning(`PR #${pr.number} blocked: possible credential in added lines`); return leak; }
  const token = process.env.GITHUB_TOKEN || process.env.GH_PAT || "";
  if (!token) throw new ReviewInfraError("GITHUB_TOKEN/GH_PAT ausente: sem token não há clone para revisar");
  ws.startDeadline();
  let v: rv.ReviewVerdict | null = null;
  try { v = await viaClone(gh, pr, token); } finally { ws.clearDeadline(); }
  return withEvidence(pr, await validated(gh, pr, v));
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
