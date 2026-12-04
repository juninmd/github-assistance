import { describe, expect, test } from "bun:test";
import { renderPrompt } from "../src/agents/project_creator/ideation/pipeline.ts";

const spec = {
  repository_name: "zebra-quartz", title: "Zebra", tagline: "tag", problem: "p", target_user: "u",
  features: [{ name: "f0", description: "d", acceptance: "a" }],
};

describe("renderPrompt with malformed model lists", () => {
  test("non-array competitors do not throw", () => {
    expect(() => renderPrompt({ ...spec, competitors: "none" })).not.toThrow();
  });

  test("non-array external_features do not throw", () => {
    expect(() => renderPrompt({ ...spec, external_features: "none" })).not.toThrow();
  });
});
