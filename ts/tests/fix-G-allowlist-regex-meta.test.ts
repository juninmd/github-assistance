import { expect, test } from "bun:test";
import { buildAllowlistToml } from "../src/agents/secret_remover/git-utils.ts";

// gitleaks compiles allowlist paths as regexes, so "[slug]" was a character class and never matched the file.
test("allowlist: file paths with regex metacharacters match the file literally", () => {
  const t = buildAllowlistToml("", [{ rule_id: "x", file: "pages/[slug].tsx", full_commit: "abc123" }]);
  const m = t.match(/^paths = (\[.*\])$/m);
  expect(m).not.toBeNull();
  const [pattern] = JSON.parse(m![1]!) as string[];
  expect(new RegExp(pattern!).test("pages/[slug].tsx")).toBe(true);
  expect(new RegExp(pattern!).test("pages/s.tsx")).toBe(false);
});
