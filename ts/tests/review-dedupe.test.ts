import { expect, test } from "bun:test";
import { groundFindings } from "../src/agents/pr_assistant/review-grounding.ts";
import { mkFinding } from "../src/agents/pr_assistant/review-verdict.ts";

// The same claim can come back twice (different line numbers, different packages' wording); it must be reported once.
const SECTION = "diff --git a/src/pay.ts b/src/pay.ts\n--- a/src/pay.ts\n+++ b/src/pay.ts\n@@ -10,3 +10,4 @@ export function charge() {\n   const total = sum(items);\n+  const avg = total / count;\n+  return avg.toFixed(2);\n }\n";
const sections = { "src/pay.ts": SECTION };
const quote = "const avg = total / count;";

test("the same claim reported twice is deduped at its highest severity", () => {
  const g = groundFindings([
    mkFinding({ file: "src/pay.ts", line: 3, severity: "warn", issue: "count pode ser 0", evidence: quote }),
    mkFinding({ file: "b/src/pay.ts", line: 90, severity: "error", issue: "divisão por zero quando count=0", evidence: `+  ${quote}` }),
  ], sections);
  expect(g.findings).toEqual([expect.objectContaining({ file: "src/pay.ts", line: 11, severity: "error", issue: "divisão por zero quando count=0" })]);
  expect(g.dropped).toEqual([]);
});
test("different quotes, files or unquoted issues are kept apart", () => {
  const g = groundFindings([
    mkFinding({ file: "src/pay.ts", severity: "warn", issue: "x", evidence: quote }),
    mkFinding({ file: "src/pay.ts", severity: "warn", issue: "y", evidence: "return avg.toFixed(2);" }),
    mkFinding({ file: "src/pay.ts", line: 11, severity: "nit", issue: "nome ruim" }),
    mkFinding({ file: "src/pay.ts", line: 11, severity: "nit", issue: "falta teste" }),
    mkFinding({ file: "(descrição do PR)", severity: "warn", issue: "sem evidências" }),
    mkFinding({ file: "(descrição do PR)", severity: "warn", issue: "Sem evidências " }),
  ], sections);
  expect(g.findings.map((f) => f.issue)).toEqual(["x", "y", "nome ruim", "falta teste", "sem evidências"]);
});
