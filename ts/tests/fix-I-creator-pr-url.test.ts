import { describe, expect, test } from "bun:test";
import { ProjectCreatorAgent } from "../src/agents/project_creator/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";
import { tmp } from "./helpers.ts";
import { join } from "node:path";

function agentWithTask(task: Record<string, any>) {
  const a = new ProjectCreatorAgent({ githubClient: {} as any, allowlist: new RepositoryAllowlist(join(tmp(), "a.json")), telegram: { sendMessage: async () => true } as any, aiClient: null, targetOwner: "me" } as any);
  a.loadTaskInstructions = () => "instr";
  (a as any).generateProjectIdea = async () => ({ repository_name: "zebra-quartz", title: "Zebra", idea_description: "d", impl_prompt: "p" });
  (a as any).createGithubRepo = async () => ({ full_name: "me/zebra-quartz", name: "zebra-quartz", default_branch: "master" });
  (a as any).ensureMasterBranch = async () => true;
  (a as any).createRoadmapBacklog = async () => [];
  (a as any).createOpencodeTask = async () => task;
  return a;
}

describe("project creator reports the PR URL opencode actually returns", () => {
  test("pr_url is taken from task_url", async () => {
    const r = await agentWithTask({ status: "task_created", task_url: "https://github.com/me/zebra-quartz/pull/1" }).run();
    expect(r.pr_url).toBe("https://github.com/me/zebra-quartz/pull/1");
  });
});
