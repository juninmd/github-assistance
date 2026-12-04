/**
 * Deterministic cross-file regression: a file this PR deletes is still referenced by the repository.
 * The model can miss it; `git grep` cannot.
 */
import { run } from "../../utils/proc.ts";
import { mkFinding, type Finding } from "./review-verdict.ts";

const DOC = /\.(md|mdx|rst|txt)$/i;
const isDoc = (p: string) => DOC.test(p) || /(^|\/)docs?\//i.test(p);

/** Paths whose diff section says the PR deletes them. */
export function deletedPaths(sections: Record<string, string>): string[] {
  return Object.entries(sections).filter(([, text]) => /^deleted file mode /m.test(text)).map(([path]) => path);
}

/** Whole-path match: `lib/a.ts` must not hit `lib/a.tsx`, `lib/a.ts.bak` or `xlib/a.ts`. */
const wholePath = (path: string) => new RegExp(`(?<![\\w-])${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-]|\\.\\w|/)`);

/** Up to `max` findings for references to deleted files; code/CI references block, docs only warn. */
export async function deletedReferences(dir: string, sections: Record<string, string>, max = 5): Promise<Finding[]> {
  const out: Finding[] = [];
  for (const path of deletedPaths(sections)) {
    const r = await run(["git", "grep", "-n", "-F", "--", path], { cwd: dir, timeoutMs: 30_000 });
    if (r.code !== 0) continue; // 1 = no reference
    const exact = wholePath(path);
    for (const line of r.stdout.split(/\r?\n/)) {
      const m = /^([^:]+):(\d+):(.*)$/.exec(line);
      if (!m || m[1] === path || !exact.test(m[3]!)) continue;
      out.push(mkFinding({ file: m[1]!, line: parseInt(m[2]!, 10), severity: isDoc(m[1]!) ? "warn" : "error",
        evidence: m[3]!.trim().slice(0, 300), issue: `Arquivo removido neste PR (\`${path}\`) ainda é referenciado aqui (linha ${m[2]}); o fluxo quebra sem ele.` }));
      if (out.length >= max) return out;
    }
  }
  return out;
}
