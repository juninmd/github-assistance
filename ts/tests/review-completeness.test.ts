import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as cg from "../src/agents/pr_assistant/credential-gate.ts";
import { incompleteReason } from "../src/agents/pr_assistant/review-completeness.ts";
import { reviewWithModels } from "../src/agents/pr_assistant/review-flow.ts";
import { refine } from "../src/agents/pr_assistant/review-refine.ts";
import { deletedReferences } from "../src/agents/pr_assistant/review-regressions.ts";
import { suggestionBlock } from "../src/agents/pr_assistant/review-suggestions.ts";
import { withReviewScope } from "../src/agents/pr_assistant/review-workspace.ts";
import { mkFinding, mkVerdict, parseReview } from "../src/agents/pr_assistant/review-verdict.ts";

const savedPath = process.env.PATH;
afterEach(() => { process.env.PATH = savedPath; });
const git = async (cwd: string, ...args: string[]) => { await Bun.spawn(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, stdout: "ignore", stderr: "ignore" }).exited; };
const read = { structured: true, tools: ["shell"] };

test("the final verdict wins over a progress JSON emitted before the diff was read", () => {
  const progress = JSON.stringify({ verdict: "REQUEST_CHANGES", summary: "Início da análise do PR", findings: [] });
  const final = JSON.stringify({ verdict: "APPROVE", summary: "Refaz a aba Dev.", findings: [{ file: "a.ts", issue: "x", severity: "nit" }] });
  expect(parseReview(`${progress}\n${final}`)).toMatchObject({ verdict: "APPROVE", summary: "Refaz a aba Dev." });
});

test("unfinished answers seen in production are not reviews", () => {
  const unfinished = [
    ["REQUEST_CHANGES", ""],
    ["REQUEST_CHANGES", "Início da análise de revisão do PR. Aguardando diff real via git diff origin/main HEAD."],
    ["APPROVE", "Carreguei a skill code-review. O PR refatora os 4 plugins. Vou analisar o diff real agora."],
    ["APPROVE", "PR adiciona guardrails. Análise em andamento, pending findings."],
    ["APPROVE", "PR adiciona o gate. Necessário investigar arquivos do PR e comparar com origin/master."],
    ["APPROVE", "clone raso, base pinada; diff não enviado para revisão; nada a avaliar"],
    ["APPROVE", "12 PRs prontos · testes locais ok · CI bloqueado por cobrança"],
    ["APPROVE", ""],
  ] as const;
  for (const [verdict, summary] of unfinished) expect(incompleteReason(mkVerdict({ verdict, summary }), read), summary).not.toBe("");
});

test("a finished review is kept, and a verdict without any tool call only counts when the diff was in the prompt", () => {
  const done = mkVerdict({ verdict: "APPROVE", summary: "Corrige o vazamento de vagas do semáforo; a análise cobriu todos os chamadores." });
  expect(incompleteReason(done, read)).toBe("");
  expect(incompleteReason(done, null)).toBe("");
  expect(incompleteReason(done, { structured: true, tools: [] })).toContain("never read");
  expect(incompleteReason(done, { structured: true, tools: ["skill"] })).toContain("never read");
  expect(incompleteReason(done, { structured: true, tools: [] }, true)).toBe("");
});

test("a blocking claim is never discarded as unfinished, nor erased by a short closing JSON", () => {
  const error = { file: "a.ts", severity: "error", issue: "perde o pagamento", evidence: "return null;" };
  const v = mkVerdict({ verdict: "REQUEST_CHANGES", summary: "1 PR pronta · bug em a.ts", findings: [mkFinding(error)] });
  expect(incompleteReason(v, { structured: true, tools: [] })).toBe("");
  const text = `${JSON.stringify({ verdict: "REQUEST_CHANGES", summary: "s", findings: [error] })}\n{"verdict":"APPROVE","summary":"ok"}`;
  expect(parseReview(text)).toMatchObject({ verdict: "REQUEST_CHANGES", findings: [{ file: "a.ts", severity: "error" }] });
});

test("a finished summary that only mentions progress wording is kept", () => {
  for (const summary of ['Adiciona o badge "Análise em andamento" ao painel', "Iniciando pelo worker, o PR troca a fila por SQLite", "Só muda lockfile; nada a avaliar além da versão"])
    expect(incompleteReason(mkVerdict({ verdict: "APPROVE", summary }), read), summary).toBe("");
});

test("a model that never opened the diff is asked again with the diff inline, and only that answer counts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rev-")), bin = mkdtempSync(join(tmpdir(), "bin-"));
  await git(dir, "init", "-q", "-b", "main"); writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
  await git(dir, "add", "-A"); await git(dir, "commit", "-qm", "base"); await git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(dir, "a.ts"), "export const a = 2;\n"); await git(dir, "commit", "-qam", "head");
  const log = join(bin, "calls");
  // Stand-in for opencode: without the diff it "approves" blindly; with the diff in the prompt it reviews it.
  writeFileSync(join(bin, "opencode"), `#!/bin/sh
[ "$1" = "--version" ] && { echo 2.6.6; exit 0; }
for last; do :; done
case "$last" in
  *"+export const a = 2;"*) echo inline >> ${log}; s='Troca a constante de 1 para 2.' ;;
  *) echo clone >> ${log}; s='Tudo certo com a mudança.' ;;
esac
printf '%s\\n' "{\\"type\\":\\"text\\",\\"part\\":{\\"text\\":\\"{\\\\\\"verdict\\\\\\":\\\\\\"APPROVE\\\\\\",\\\\\\"summary\\\\\\":\\\\\\"$s\\\\\\",\\\\\\"findings\\\\\\":[]}\\"}}"
`);
  chmodSync(join(bin, "opencode"), 0o755);
  process.env.PATH = `${bin}:${savedPath}`;
  const pr: any = { number: 1, title: "t", body: "", base: { ref: "main", repo: { full_name: "o/r" } }, head: { ref: "f", sha: "s" } };
  const gh: any = { getFiles: async () => [{ filename: "a.ts", patch: "@@ -1 +1 @@\n-export const a = 1;\n+export const a = 2;" }] };
  const r = await withReviewScope(() => reviewWithModels(gh, dir, pr, ["litellm/cloud/auto"]));
  expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["clone", "inline"]);
  expect(r!.verdict).toMatchObject({ verdict: "APPROVE", summary: "Troca a constante de 1 para 2." });
});

test("suggestions that would break the file when applied are dropped", () => {
  const block = (original: string, suggestion: string) => suggestionBlock(mkFinding({ evidence: original.trim(), suggestion }), original);
  expect(block("    await discardBody(res);", "N/A")).toBe("");
  expect(block("  await expect(page).toBeVisible({ timeout: 60_000 })", "Reduzir timeout para 10 segundos para testes mais ágeis")).toBe("");
  expect(block("    expect(ordered.slice(0, 5).sort()).toEqual([", "Verificar se a lógica de ordenação está alinhada")).toBe("");
  expect(block("# Environment and secrets", "# Environment and secrets\\n.env\\n.env.local")).toBe("");
  // the next line holds `--jq ...`: losing the backslash would orphan it
  expect(block("  tries=$(gh api \"commits?per_page=100\" \\", "  tries=$(gh api --paginate \"commits?per_page=100\" | wc -l)")).toBe("");
  expect(block("  run --a \\", "  run --b \\")).toContain("run --b \\");
  expect(block("  });", "  }")).toContain("```suggestion");
  expect(block('  return rows.join("");', '  return rows.join("\\n") + "\\n";')).toContain("```suggestion");
  expect(block("  Remover item do carrinho", "  Remover itens do carrinho")).toContain("```suggestion");
  expect(block("    pass", "    ...")).toContain("```suggestion");
});

test("a removed symlink is not a lost file, and a path used as test data only warns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "refs-"));
  await git(dir, "init", "-q"); mkdirSync(join(dir, "scripts"));
  symlinkSync("/tmp/elsewhere", join(dir, "node_modules")); writeFileSync(join(dir, "kaito.rs"), "x\n");
  writeFileSync(join(dir, "Dockerfile"), "COPY node_modules /app\n");
  writeFileSync(join(dir, "scripts", "lock.test.mjs"), "check('src/kaito.rs'); check('kaito.rs');\n");
  await git(dir, "add", "-A", "-f"); await git(dir, "commit", "-qm", "base"); await git(dir, "rm", "-q", "--cached", "node_modules", "kaito.rs"); await git(dir, "commit", "-qm", "rm");
  const found = await deletedReferences(dir, {
    node_modules: "diff --git a/node_modules b/node_modules\ndeleted file mode 120000\n", "kaito.rs": "diff --git a/kaito.rs b/kaito.rs\ndeleted file mode 100644\n",
  });
  expect(found.map((f) => [f.file, f.severity])).toEqual([["scripts/lock.test.mjs", "warn"]]);
});

test("references in tests never crowd out the one that breaks the code", async () => {
  const dir = mkdtempSync(join(tmpdir(), "refs-"));
  await git(dir, "init", "-q"); mkdirSync(join(dir, "e2e")); mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "e2e", "a.ts"), "use('lib.sh');\n".repeat(6)); writeFileSync(join(dir, "src", "run.sh"), "source lib.sh\n");
  await git(dir, "add", "-A"); await git(dir, "commit", "-qm", "x");
  const found = await deletedReferences(dir, { "lib.sh": "diff --git a/lib.sh b/lib.sh\ndeleted file mode 100644\n" });
  expect(found).toHaveLength(5);
  expect(found[0]).toMatchObject({ file: "src/run.sh", severity: "error" });
});

test("a credential block names the file and its real line, never the value", async () => {
  const value = "ghp_" + "A".repeat(36);
  const pr: any = { number: 9, head: { sha: "h", repo: { full_name: "o/r" } }, base: { repo: { full_name: "o/r" } } };
  const gh: any = { getFiles: async () => [{ filename: "ok.ts", patch: "@@ -1 +1,2 @@\n a\n+b" }, { filename: "src/key.ts", patch: `@@ -40,2 +40,3 @@\n ctx\n+first\n-old\n+const t = "${value}";` }] };
  const v = (await cg.prCredentialScan(gh, pr)).block!;
  expect(v.findings.map((f) => [f.file, f.line, f.severity])).toEqual([["src/key.ts", 42, "error"]]);
  expect(JSON.stringify(v)).not.toContain(value);
});

test("a block the second model could not check says so", async () => {
  const f = mkFinding({ file: "a.ts", line: 1, severity: "error", issue: "quebra", evidence: "const total = 1;" });
  const v = mkVerdict({ verdict: "REQUEST_CHANGES", summary: "s", findings: [f] });
  const sections = { "a.ts": "@@ -0,0 +1 @@\n+const total = 1;" };
  const out = await refine({ number: 1, title: "t" } as any, v, sections, () => null, async () => null);
  expect(out.verdict).toBe("REQUEST_CHANGES");
  expect(out.summary).toContain("Verificação independente indisponível");
});
