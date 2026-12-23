import { afterEach, expect, test } from "bun:test";
import { canMergeAuthor, mergeAuthors } from "../src/agents/pr_assistant/merge-authors.ts";

const saved = { ...process.env };
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); });

test("only the owner and the bot's own App may have PRs merged by default", () => {
  delete process.env.GITHUB_BOT_LOGIN;
  const allowed = mergeAuthors("juninmd", null, {});
  for (const ok of ["juninmd", "JUNINMD", "juninmd-bot[bot]"]) expect(canMergeAuthor(ok, allowed)).toBe(true);
  for (const no of ["dependabot[bot]", "renovate[bot]", "google-labs-jules[bot]", "github-actions[bot]", "Copilot", "gh-assistance[bot]", "juninmd-bot", "rando", "", null, undefined])
    expect(canMergeAuthor(no as any, allowed)).toBe(false);
});
test("the live App login counts; extra bots only when listed on purpose", () => {
  expect(canMergeAuthor("renamed-bot[bot]", mergeAuthors("juninmd", "renamed-bot[bot]", {}))).toBe(true);
  const allowed = mergeAuthors("juninmd", null, { PR_MERGE_EXTRA_AUTHORS: " dependabot[bot] , " });
  expect(canMergeAuthor("dependabot[bot]", allowed)).toBe(true);
  expect(canMergeAuthor("renovate[bot]", allowed)).toBe(false);
});
