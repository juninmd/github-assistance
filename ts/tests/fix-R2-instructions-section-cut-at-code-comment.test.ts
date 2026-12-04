import { expect, test } from "bun:test";
import { getInstructionsSection } from "../src/agents/core/utils.ts";

// A '# comment' inside a fenced code block is content, not a heading; it must not end the section.
test("a '#' line inside a code fence does not end the section", () => {
  const doc = "## Mission\nRun:\n```bash\n# install deps\nbun install\n```\nThen verify.\n## Next\nn";
  expect(getInstructionsSection(doc, "## Mission")).toBe("Run:\n```bash\n# install deps\nbun install\n```\nThen verify.");
});

test("a real heading after the fence still ends the section", () => {
  const doc = "## Mission\nm1\n```sh\n# comment\n```\n## Next\nn";
  expect(getInstructionsSection(doc, "mission")).toBe("m1\n```sh\n# comment\n```");
});
