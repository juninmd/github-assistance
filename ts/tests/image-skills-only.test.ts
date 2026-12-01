import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The fleet runs on juninmd/skills only: the image bakes skills + global AGENTS.md, never opencode agents. */
const dockerfile = readFileSync(join(import.meta.dir, "..", "..", "Dockerfile"), "utf8");

test("image installs juninmd/skills and no opencode agents", () => {
  expect(dockerfile).toContain(".agents/skills/.");
  expect(dockerfile).toContain(".agents/AGENTS.md");
  expect(dockerfile).not.toContain(".config/opencode/agents");
  expect(dockerfile).not.toContain("config/opencode-agents");
});
