import { describe, expect, test } from "bun:test";
import { IdeationPipeline } from "../src/agents/project_creator/ideation/pipeline.ts";

const fromSequence = (responses: string[]) => {
  let i = 0;
  return async (_p: string) => responses[Math.min(i++, responses.length - 1)];
};
const quiet = () => {};

describe("ideation pipeline with non-string repository_name", () => {
  test("numeric candidate name is dropped and the run returns null instead of throwing", async () => {
    const generate = fromSequence([JSON.stringify({ candidates: [{ repository_name: 42, idea_description: "x" }] })]);
    const p = new IdeationPipeline(generate, quiet, { attempts: 1 });
    await expect(p.run([], [])).resolves.toBeNull();
  });

  test("numeric spec repository_name fails the quality gate instead of throwing", async () => {
    const candidate = { repository_name: "notes-sync", idea_description: "sync notes across devices" };
    const spec = {
      repository_name: 42, tech_stack: "TypeScript", idea_description: "a".repeat(90),
      features: [{ name: "a" }, { name: "b" }, { name: "c" }, { name: "d" }],
      roadmap_features: Array.from({ length: 8 }, (_, i) => `r${i}`),
    };
    const critique = { scores: [{ index: 0, novelty: 5, utility: 5, fit: 5, feasibility: 5, distinctiveness: 5 }] };
    const generate = fromSequence([JSON.stringify({ candidates: [candidate] }), JSON.stringify(critique), JSON.stringify(spec)]);
    const p = new IdeationPipeline(generate, quiet, { attempts: 1 });
    await expect(p.run([], [])).resolves.toBeNull();
  });
});
