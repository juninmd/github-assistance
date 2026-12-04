import { expect, test } from "bun:test";
import { PRAssistantAgent } from "../src/agents/pr_assistant/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";
import { tmp } from "./helpers.ts";
import { join } from "node:path";
import { writeFileSync } from "node:fs";

const build = () => {
  const pol = join(tmp(), "a.json");
  writeFileSync(pol, JSON.stringify({ defaults: { mode: "merge", merge: true, require_evidence: true } }));
  return new PRAssistantAgent({ githubClient: {} as any, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram: {} as any,
    autonomyPolicyPath: pol, aiClient: null, opencodeReviewActive: false, requireReview: false, localChecks: async () => [true, "stub"] });
};

test("an explicit 0 in OPENCODE_REVIEW_MAX_PER_RUN is honored as a zero review budget", () => {
  const prev = process.env.OPENCODE_REVIEW_MAX_PER_RUN;
  process.env.OPENCODE_REVIEW_MAX_PER_RUN = "0";
  try {
    expect((build() as any).reviews.o.budget).toBe(0);
  } finally {
    if (prev === undefined) delete process.env.OPENCODE_REVIEW_MAX_PER_RUN; else process.env.OPENCODE_REVIEW_MAX_PER_RUN = prev;
  }
});

test("an explicit 0 in OPENCODE_REVIEW_WAIT_SECONDS is honored as a zero slot wait", () => {
  const prev = process.env.OPENCODE_REVIEW_WAIT_SECONDS;
  process.env.OPENCODE_REVIEW_WAIT_SECONDS = "0";
  try {
    expect((build() as any).reviews.o.waitSeconds).toBe(0);
  } finally {
    if (prev === undefined) delete process.env.OPENCODE_REVIEW_WAIT_SECONDS; else process.env.OPENCODE_REVIEW_WAIT_SECONDS = prev;
  }
});
