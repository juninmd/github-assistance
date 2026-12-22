/** Owner decision 2026-12-22: a plainly made-up credential in a test file warns; everything else keeps blocking. */
import { expect, test } from "bun:test";
import { scanAddedLines } from "../src/agents/pr_assistant/billing-gate.ts";
import { prCredentialScan } from "../src/agents/pr_assistant/credential-gate.ts";
import { isFictitiousCredential, isTestFile } from "../src/agents/pr_assistant/fictitious-credential.ts";
import { addedText, toFindings } from "../src/agents/pr_assistant/review-sast.ts";
import { parseDiff } from "../src/agents/pr_assistant/review-lines.ts";

const T = "tests/redact.test.ts";
// Built in parts so no scanner sees a credential in this file.
const G = "AI" + "za", SK = "s" + "k-", url = (cred: string, host: string) => `"https:/` + `/${cred}@${host}/a"`;
const REAL_G = G + "SyB7x9Qw2Lr5Tn8Vk3Jm6Hp4Zc1Fd0Gs9Yu", FAKE_G = G + "SyFAKE" + "0".repeat(29), REAL_SK = SK + "proj-9fK2xQ7Lm4Rt8Wz3Vb6Np1Yc5Hd0Js";

test("the values that blocked real PRs by mistake are recognised", () => {
  for (const line of [`redact("${FAKE_G}")`, `redact("${SK}ant-api03-abcdefghijklmnop")`, url("user:pass", "github.com"), url("user:pass", "example.com")]) expect(isFictitiousCredential(T, line)).toBe(true);
});
test("a value that may be real keeps blocking in a test file", () => {
  for (const line of [`k("${REAL_G}")`, `k("${REAL_SK}")`, url("admin:password", "db.corp.com"), url("user:h7Kq9zP2", "example.com"), url("deploy:pass", "github.com"),
    `k("${FAKE_G}", "${REAL_SK}")`, `k("${FAKE_G}", "${UNKNOWN}")`, `-----BEGIN RSA ${"PRIVATE"} KEY----- FAKE`, "const token = readToken();", "", undefined]) expect(isFictitiousCredential(T, line)).toBe(false);
  expect(isFictitiousCredential(T, `"${FAKE_G}"`, "known-secret")).toBe(false);
});
const PAT = "gh" + "p_" + "q8Zr5Tn2Lw9Xc4Vb7Mk1Hd6Js3Fg0PyRtUeWa", bare = (cred: string, host: string) => url(cred, host).slice(1, -3);
const UNKNOWN = "q8Zr5Tn2L" + "w9Xc4Vb7Mk1", named = (name: string, value: string) => `c(${url("user:pass", "localhost")}, { ${name}: "${value}" })`;
test("a fake value never hides a real one on the same line", () => {
  for (const line of [url(`${PAT}:pass`, "localhost"), `URL=${bare("user:pass", "localhost")};TOKEN=${PAT}`, url("user:p@55w0rdX7q", "pg.corp.com"),
    named("password", "Kq9!" + "zP2xR"), named("apiKey", "k7Rq2Z" + "p9Lx4W"), named("secret", "qwmzkrtypl" + "vbnxgdhsjf"),
    `"Bearer ${"A".repeat(22)}${UNKNOWN}${UNKNOWN}"`, `FAKE_API_KEY=${UNKNOWN}`]) expect(isFictitiousCredential(T, line)).toBe(false);
});
test("a fake URL does not hide a code flaw reported on the line", () => {
  const line = `exec(cmd + input + ${url("user:pass", "example.com")})`;
  expect(isFictitiousCredential(T, line, "semgrep:javascript.exec")).toBe(false);
  expect(isFictitiousCredential(T, line, "gitleaks:generic-api-key")).toBe(true);
});
test("fake passwords, plain URL paths and test names do not cause a block", () => {
  for (const line of [url("user:FAKE", "github.com"), url("user:000", "github.com"), url("admin:000000", "github.com"), `"${bare("user:pass", "github.com")}/acme/repo2/pulls"`, `test("redactsGoogleV2ApiKeys", () => redact("${FAKE_G}"))`]) expect(isFictitiousCredential(T, line)).toBe(true);
});
test("only test files get the exception", () => {
  for (const p of [T, "src/a.spec.tsx", "pkg/__tests__/a.ts", "pkg/x_test.go", "test_api.py", "mcp/test/parse.test.mjs"]) expect(isTestFile(p)).toBe(true);
  for (const p of ["src/redact.ts", ".env.example", "src/latest/a.ts", "src/contest.ts", "docs/testing.md", "deploy/environments/test/values.yaml", "tests/.env"]) { expect(isTestFile(p)).toBe(false); expect(isFictitiousCredential(p, `"${FAKE_G}"`)).toBe(false); }
});

const pr: any = { number: 1, base: { repo: { full_name: "o/r" } }, head: { sha: "s", repo: { full_name: "o/r" } } };
const gh = (file: string, ...lines: string[]): any => ({ getFiles: async () => [{ filename: file, status: "modified", additions: lines.length, patch: `@@ -9,0 +10,${lines.length} @@\n` + lines.map((l) => "+" + l).join("\n") }] });
test("review gate: fake warns with its line, real blocks, and neither shows the value", async () => {
  const fake = await prCredentialScan(gh(T, "a", `"${FAKE_G}"`), pr);
  expect(fake.block).toBeNull(); expect(fake.warnings).toEqual([expect.objectContaining({ file: T, line: 11, severity: "warn" })]);
  const both = await prCredentialScan(gh(T, `"${FAKE_G}"`, `"${REAL_SK}"`), pr);
  expect(both.block!.verdict).toBe("REQUEST_CHANGES"); expect(both.block!.findings.map((f) => [f.line, f.severity])).toEqual([[11, "error"], [10, "warn"]]);
  expect(JSON.stringify([fake, both])).not.toContain(FAKE_G); expect(JSON.stringify(both)).not.toContain(REAL_SK);
  expect((await prCredentialScan(gh("src/a.ts", `"${FAKE_G}"`), pr)).block).not.toBeNull();
});
test("the merge-time scan follows the same rule", async () => {
  const rules = async (file: string, line: string) => (await scanAddedLines(gh(file, line), { ...pr, number: Math.random() })).length > 0;
  expect(await rules(T, `"${FAKE_G}"`)).toBe(false);
  expect(await rules(T, `"${REAL_G}"`)).toBe(true);
  expect(await rules("src/a.ts", `"${FAKE_G}"`)).toBe(true);
});
test("static analysis: the same line warns in a test and blocks in source", () => {
  const at = (file: string, line: string) => { const d = `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -0,0 +1 @@\n+${line}\n`;
    return toFindings([{ file, line: 1, rule_id: "trufflehog:URI" }], parseDiff(d), addedText(d))[0]!.severity; };
  expect(at(T, url("user:pass", "github.com"))).toBe("warn");
  expect(at(T, url("svc:h7Kq9zP2", "db.corp.com"))).toBe("error");
  expect(at("src/a.ts", url("user:pass", "github.com"))).toBe("error");
});
