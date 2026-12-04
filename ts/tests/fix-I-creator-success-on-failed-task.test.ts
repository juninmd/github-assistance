import { describe, expect, test } from "bun:test";
import { ProjectCreatorAgent } from "../src/agents/project_creator/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";
import { tmp } from "./helpers.ts";
import { join } from "node:path";

function agentWithTask(task: Record<string, any>, sent: string[]) {
  const telegram = { sendMessage: async (text: string) => { sent.push(text); return true; } };
  const a = new ProjectCreatorAgent({ githubClient: {} as any, allowlist: new RepositoryAllowlist(join(tmp(), "a.json")), telegram: telegram as any, aiClient: null, targetOwner: "me" } as any);
  a.loadTaskInstructions = () => "instr";
  (a as any).generateProjectIdea = async () => ({ repository_name: "zebra-quartz", title: "Zebra", idea_description: "d", impl_prompt: "p" });
  (a as any).createGithubRepo = async () => ({ full_name: "me/zebra-quartz", name: "zebra-quartz", default_branch: "master" });
  (a as any).ensureMasterBranch = async () => true;
  (a as any).createRoadmapBacklog = async () => [];
  (a as any).createOpencodeTask = async () => task;
  return a;
}

describe("project creator does not report success when the opencode task failed", () => {
  test("a failed opencode task yields a failed status and no success notification", async () => {
    const sent: string[] = [];
    const r = await agentWithTask({ status: "opencode_failed" }, sent).run();
    expect(r.status).toBe("failed");
    expect(r.reason).toBe("opencode_failed");
    expect(sent.some((t) => t.includes("PROJETO CRIADO COM SUCESSO"))).toBe(false);
  });
  test("a successful opencode task still reports task_created", async () => {
    const sent: string[] = [];
    const r = await agentWithTask({ status: "task_created", task_url: "https://github.com/me/zebra-quartz/pull/1" }, sent).run();
    expect(r.status).toBe("task_created");
    expect(sent.some((t) => t.includes("PROJETO CRIADO COM SUCESSO"))).toBe(true);
  });
});
