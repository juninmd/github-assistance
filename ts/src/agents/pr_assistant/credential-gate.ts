/**
 * Blocks a PR whose added lines contain credential-like content (critical REQUEST_CHANGES → draft + failing status until a new
 * commit removes it). Scans only lines the PR adds; findings never include the secret value.
 */
import { scanText } from "../../utils/secret-scan.ts";
import type { GithubClient, PR } from "../../github/client.ts";
import { mkFinding, mkVerdict, REQUEST_CHANGES, type Finding, type ReviewVerdict } from "./review-verdict.ts";
import { sideLines } from "./review-grounding.ts";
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
/** Critical verdict naming the file and line of each credential-like value the PR adds, else null. */
export async function prCredentialVerdict(gh: GithubClient, pr: PR): Promise<ReviewVerdict | null> {
  const hits = (await prAdded(gh, pr)).flatMap((a) => (credentialVerdict(a.text)?.findings ?? []).map((f) => ({ ...f, file: a.file, line: fileLine(a, f.line) })));
  return hits.length ? credentialBlock(hits) : null;
}
const credentialBlock = (findings: Finding[]): ReviewVerdict => mkVerdict({
  verdict: REQUEST_CHANGES, summary: "PR bloqueado: possível credencial exposta nas linhas adicionadas.", model: MODEL_LABEL, findings,
});
/** Critical verdict when `text` contains credential-like content, else null. */
export function credentialVerdict(text: string): ReviewVerdict | null {
  const findings = scanText(text, { env: {} });
  if (!findings.length) return null;
  return credentialBlock(findings.map((i) => mkFinding({ file: "(diff)", line: Number(i.line), severity: "error", issue: `Possível credencial exposta (${i.rule_id}). Remova o valor do código, revogue a credencial no provedor e use variável de ambiente ou secret.` })));
}
