/**
 * Blocks a PR whose added lines contain credential-like content (critical REQUEST_CHANGES → draft + failing status until a new
 * commit removes it). Scans only lines the PR adds; findings never include the secret value.
 */
import { scanText } from "../../utils/secret-scan.ts";
import type { GithubClient, PR } from "../../github/client.ts";
import { mkFinding, mkVerdict, REQUEST_CHANGES, type Finding, type ReviewVerdict } from "./review-verdict.ts";
import { sideLines } from "./review-grounding.ts";
import { FICTITIOUS_ISSUE, isFictitiousCredential } from "./fictitious-credential.ts";
import { addedLinesOf, addedText } from "./billing-gate.ts";

export const MODEL_LABEL = "credential-scan";
export const addedLines = addedLinesOf;
type Added = { file: string; text: string; patch?: string };
/** Added lines per changed file of the PR, uncapped. Throws on an unreadable file so runReview fails closed. */
async function prAdded(gh: GithubClient, pr: PR): Promise<Added[]> {
  const parts: Added[] = [];
  for (const f of await gh.getFiles(pr.base.repo.full_name, pr.number)) {
    const added = await addedText(gh, pr, f); // patchless files (GitHub omits large diffs) are read at head
    if (added === null) throw new Error(`unreadable added file: ${f.filename}`);
    parts.push({ file: f.filename, text: added, patch: f.patch });
  }
  return parts;
}
export const prAddedText = async (gh: GithubClient, pr: PR): Promise<string> => (await prAdded(gh, pr)).map((a) => a.text).join("\n");
/** Line in the new file: the scan counts added lines only, so map the nth one back; a patchless file was scanned whole. */
const fileLine = (a: Added, n: number) => (typeof a.patch === "string" ? [...sideLines(a.patch).added.keys()][n - 1] ?? 0 : n);
export type CredentialScan = { block: ReviewVerdict | null; warnings: Finding[] };
/** Credential-like values the PR adds, by file and line: a critical verdict when any may be real; made-up test values only warn. */
export async function prCredentialScan(gh: GithubClient, pr: PR): Promise<CredentialScan> {
  const errors: Finding[] = [], warnings: Finding[] = [];
  for (const a of await prAdded(gh, pr)) {
    const lines = a.text.split(/\r?\n/);
    for (const hit of scanText(a.text, { env: {} })) {
      const at = { file: a.file, line: fileLine(a, hit.line) };
      if (isFictitiousCredential(a.file, lines[hit.line - 1], hit.rule_id)) warnings.push(mkFinding({ ...at, severity: "warn", issue: FICTITIOUS_ISSUE(hit.rule_id) }));
      else errors.push(credentialFinding(hit.rule_id, at));
    }
  }
  return { block: errors.length ? credentialBlock([...errors, ...warnings]) : null, warnings };
}
const credentialFinding = (rule: string, at: { file: string; line: number }) => mkFinding({ ...at, severity: "error",
  issue: `Possível credencial exposta (${rule}). Remova o valor do código, revogue a credencial no provedor e use variável de ambiente ou secret.` });
const credentialBlock = (findings: Finding[]): ReviewVerdict => mkVerdict({
  verdict: REQUEST_CHANGES, summary: "PR bloqueado: possível credencial exposta nas linhas adicionadas.", model: MODEL_LABEL, findings,
});
/** Critical verdict when `text` contains credential-like content, else null. */
export function credentialVerdict(text: string): ReviewVerdict | null {
  const findings = scanText(text, { env: {} });
  if (!findings.length) return null;
  return credentialBlock(findings.map((i) => credentialFinding(i.rule_id, { file: "(diff)", line: Number(i.line) })));
}
