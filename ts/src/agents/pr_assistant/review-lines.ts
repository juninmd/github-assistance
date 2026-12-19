/** Line validation and de-duplication of review findings (deterministic reflection). */
import type { GithubClient } from "../../github/client.ts";
import { sourceFromFiles, suggestionBlock, type Source } from "./review-suggestions.ts";
import type { Finding } from "./review-verdict.ts";
import { cachedPrFiles } from "./pr-read-cache.ts";

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const FILE = /^\+\+\+ (.+)$/;
const C_ESCAPES: Record<string, string> = { t: "\t", n: "\n", r: "\r", '"': '"', "\\": "\\" };

/** Undo git's C-quoting ("b/caf\303\251.ts" -> b/café.ts); unquoted paths pass through unchanged. */
export function unquoteGitPath(p: string): string {
  if (p.length < 2 || !p.startsWith('"') || !p.endsWith('"')) return p;
  const body = p.slice(1, -1), bytes: number[] = [];
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c !== "\\") { bytes.push(...Buffer.from(c, "utf8")); continue; }
    const oct = /^[0-7]{3}/.exec(body.slice(i + 1));
    if (oct) { bytes.push(parseInt(oct[0], 8)); i += 3; continue; }
    const esc = body[++i] ?? "";
    bytes.push(...Buffer.from(C_ESCAPES[esc] ?? esc, "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}
/** New-side path from a `+++ b/<path>` header (quoted or not); null for `+++ /dev/null` and other lines. */
export function diffNewPath(raw: string): string | null {
  const m = FILE.exec(raw);
  if (!m) return null;
  const p = unquoteGitPath(m[1]!);
  return p.startsWith("b/") ? p.slice(2) : null;
}

export function parsePatch(patch: string): Set<number> {
  const lines = new Set<number>();
  let cur = 0;
  for (const raw of (patch || "").split(/\r?\n/)) {
    const m = HUNK.exec(raw);
    if (m) { cur = parseInt(m[1]!, 10); continue; }
    if (!cur || raw.startsWith("\\") || raw.startsWith("-")) continue;
    lines.add(cur++);
  }
  return lines;
}
export function parseDiff(diff: string): Map<string, Set<number>> {
  const result = new Map<string, Set<number>>();
  let path = ""; let chunk: string[] = [];
  const flush = () => { if (path) { const s = result.get(path) ?? new Set(); for (const n of parsePatch(chunk.join("\n"))) s.add(n); result.set(path, s); } };
  for (const raw of (diff || "").split(/\r?\n/)) {
    const p = diffNewPath(raw);
    if (raw.startsWith("diff --git ")) { flush(); path = ""; chunk = []; }
    else if (p !== null) path = p;
    else chunk.push(raw);
  }
  flush();
  return result;
}
const key = (f: Finding) => `${f.file}\0${f.line}\0${f.issue.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;
export function validateFindings(findings: Iterable<Finding>, visible: Map<string, Set<number>>): Finding[] {
  const out: Finding[] = []; const seen = new Set<string>();
  for (let f of findings) {
    if (!f.issue.trim()) continue;
    if (f.line && !visible.get(f.file)?.has(f.line)) f = { ...f, line: 0 };
    const k = key(f);
    if (seen.has(k)) continue;
    seen.add(k); out.push(f);
  }
  return out;
}
const ICONS: Record<string, string> = { error: "🔴", warn: "🟠", warning: "🟠", nit: "🟡", info: "🔵" };
/** One inline comment per finding on a visible line; with `source`, a one-click "Apply suggestion" block when the fix is local to that line. */
export const inlineComments = (findings: Iterable<Finding>, visible: Map<string, Set<number>>, source?: Source) =>
  [...findings].filter((f) => f.line && visible.get(f.file)?.has(f.line)).map((f) => {
    const suggestion = source ? suggestionBlock(f, source.get(f.file)?.get(f.line)) : "";
    return { path: f.file, line: f.line, side: "RIGHT", body: `${ICONS[f.severity] ?? "🟡"} **${f.severity}** — ${f.issue}${suggestion ? `\n\n${suggestion}` : ""}` };
  });
/** Visible new-side lines per file from the PR's file patches. */
export async function visibleFromPr(gh: GithubClient, pr: any): Promise<Map<string, Set<number>>> {
  const files = await cachedPrFiles(gh, pr);
  return new Map(files.map((f: any) => [f.filename, parsePatch(f.patch ?? "")]));
}
/** Visible lines and their raw text from a single files call. */
export async function prLines(gh: GithubClient, pr: any): Promise<{ visible: Map<string, Set<number>>; source: Source }> {
  const files = await cachedPrFiles(gh, pr);
  return { visible: new Map(files.map((f: any) => [f.filename, parsePatch(f.patch ?? "")])), source: sourceFromFiles(files) };
}
