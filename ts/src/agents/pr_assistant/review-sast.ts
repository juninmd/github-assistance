/** Static analysis (gitleaks, trufflehog, trivy, semgrep) on the PR clone; findings on lines the PR adds join the review. */
import { gitleaksEnabled, gitleaksScan } from "../../utils/secret-scan.ts";
import { sastScan } from "../../utils/sast-scan.ts";
import { run } from "../../utils/proc.ts";
import { getLogger } from "../../utils/logger.ts";
import { diffNewPath, parseDiff } from "./review-lines.ts";
import { FICTITIOUS_ISSUE, SECRET_RULE, isFictitiousCredential } from "./fictitious-credential.ts";
import { enabled } from "./review-flags.ts";
import { mkFinding, mkVerdict, REQUEST_CHANGES, type Finding, type ReviewVerdict } from "./review-verdict.ts";

const log = getLogger("review");
export const SAST_MODEL = "sast";
export const sastReviewEnabled = () => enabled("REVIEW_SAST_ENABLED", true);
type Raw = { file?: string; rule_id: string; line: number };

/** Pure: keep findings on added lines, secrets as `error` (block), the rest and made-up test values as `warn`. Never carries the secret value. */
export type AddedText = Map<string, Map<number, string>>;
/** Added lines of a `git diff --unified=0`, keyed by new-file line, so a finding can be judged by what it matched. */
export function addedText(diff: string): AddedText {
  const out: AddedText = new Map();
  let cur = 0, lines: Map<number, string> | null = null;
  for (const raw of (diff ?? "").split(/\r?\n/)) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (h) { cur = parseInt(h[1]!, 10); continue; }
    const file = diffNewPath(raw);
    if (file !== null) { lines = new Map(); out.set(file, lines); continue; }
    // A bare "+++" guard would skip added lines like "+++i;"; only the /dev/null header is not content.
    if (!cur || !lines || raw === "+++ /dev/null" || raw.startsWith("---") || raw.startsWith("diff --git") || raw.startsWith("index ") || raw.startsWith("\\")) continue;
    if (raw.startsWith("+")) lines.set(cur++, raw.slice(1)); else if (!raw.startsWith("-")) cur++;
  }
  return out;
}
const EMPTY_ASSIGN = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(?:""|'')?\s*$/;
export function toFindings(raw: Raw[], added: Map<string, Set<number>>, text?: AddedText): Finding[] {
  const seen = new Set<string>(), out: Finding[] = [];
  for (const r of raw) {
    const file = r.file ?? "", k = `${file}:${r.line}:${r.rule_id}`;
    if (!file || !r.line || !added.get(file)?.has(r.line) || seen.has(k)) continue;
    seen.add(k);
    const secret = SECRET_RULE.test(r.rule_id);
    // `VITE_API_TOKEN=` in an example is not a credential: the matched value is empty.
    if (secret && EMPTY_ASSIGN.test(text?.get(file)?.get(r.line) ?? "")) continue;
    if (secret && isFictitiousCredential(file, text?.get(file)?.get(r.line), r.rule_id)) { out.push(mkFinding({ file, line: r.line, severity: "warn", issue: FICTITIOUS_ISSUE(r.rule_id) })); continue; }
    out.push(mkFinding({ file, line: r.line, severity: secret ? "error" : "warn",
      issue: secret ? `Análise estática (${r.rule_id}): possível credencial. Remova do código, revogue no provedor e use secret/variável de ambiente.`
        : `Análise estática (${r.rule_id}): achado de segurança em linha alterada por este PR.` }));
  }
  return out;
}
/** Fail-open: a broken scanner never blocks the review. */
export async function prSastFindings(dir: string, baseRef: string): Promise<Finding[]> {
  if (!sastReviewEnabled()) return [];
  try {
    const diff = await run(["git", "diff", "--unified=0", `origin/${baseRef}`, "HEAD"], { cwd: dir, timeoutMs: 60_000 });
    if (diff.code !== 0) return [];
    const added = parseDiff(diff.stdout), files = new Set(added.keys());
    if (!files.size) return [];
    const [scanned, leaks] = await Promise.all([sastScan(dir, files), gitleaksEnabled() ? gitleaksScan(dir) : Promise.resolve([])]);
    const raw: Raw[] = [...scanned, ...leaks];
    return toFindings(raw, added, addedText(diff.stdout));
  } catch (e) { log.warning(`sast scan failed: ${(e as Error).name}`); return []; }
}
const MAX_PROMPT_FINDINGS = 30;
/** Pure: SAST context for the opencode prompt (type, file, line; never the matched value). */
export function promptBlock(found: Finding[]): string {
  if (!found.length) return "";
  const rows = found.slice(0, MAX_PROMPT_FINDINGS).map((f) => `- \`${f.file}\` linha ${f.line} (${f.severity}): ${f.issue}`);
  return "Análise estática (gitleaks/trufflehog/trivy/semgrep) já rodou neste PR. Estes achados já serão anexados ao veredito, " +
    "não os repita como findings; use-os para focar a revisão e diga no `summary` se algum parecer falso positivo:\n" +
    `${rows.join("\n")}\n`;
}
/** Adds SAST findings to a verdict; with no model verdict, only a blocking secret produces one. */
export function mergeSast(v: ReviewVerdict | null, found: Finding[]): ReviewVerdict | null {
  if (!found.length) return v;
  const blocking = found.some((f) => f.severity === "error");
  const note = `Análise estática: ${found.length} achado(s) em linhas deste PR.`;
  if (!v) return blocking ? mkVerdict({ verdict: REQUEST_CHANGES, summary: note, findings: found, model: SAST_MODEL }) : null;
  return { ...v, verdict: blocking ? REQUEST_CHANGES : v.verdict, summary: `${v.summary} ${note}`.trim(), findings: [...v.findings, ...found] };
}
