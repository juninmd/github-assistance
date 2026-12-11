import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyAllowlistLocally } from "../src/agents/secret_remover/git-utils.ts";
import { tmp } from "./helpers.ts";

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

// Real repo + local bare origin so the happy path would reach createPull if the guard were missing.
function repoWithOrigin() {
  const root = tmp();
  const origin = join(root, "origin.git"), work = join(root, "work");
  mkdirSync(work);
  git(root, ["init", "--bare", "-q", "-b", "main", origin]);
  git(work, ["init", "-q", "-b", "main"]);
  git(work, ["config", "user.email", "t@t"]);
  git(work, ["config", "user.name", "t"]);
  writeFileSync(join(work, "README.md"), "x\n");
  git(work, ["add", "README.md"]);
  git(work, ["commit", "-qm", "init"]);
  git(work, ["remote", "add", "origin", origin]);
  git(work, ["push", "-q", "-u", "origin", "main"]);
  return work;
}

const FINDING = { rule_id: "generic-api-key", file: "cfg/app.ts", line: 3, full_commit: "abc123def456" };
const REPO = "o/r";
const TITLE = `[agent/secret_remover] Security hardening for ${REPO}`;

function fakeGh(openPulls: any[]) {
  const created: any[] = [];
  const gh: any = {
    getPulls: async () => openPulls,
    createPull: async (_repo: string, p: any) => { created.push(p); return { number: 1, html_url: "https://github.com/o/r/pull/1", base: { repo: { full_name: REPO } } }; },
    get: async () => ({}), post: async () => ({}), patch: async () => ({}), put: async () => ({}),
  };
  return { gh, created };
}

test("allowlist PR is not reopened while an equivalent one is still open", async () => {
  const cloneDir = repoWithOrigin();
  const { gh, created } = fakeGh([{ number: 7, title: TITLE, head: { ref: "agent/security-hardening-for-o-r-20260101000000" } }]);
  const logs: string[] = [];
  const ok = await applyAllowlistLocally(gh, REPO, [FINDING], cloneDir, "", (m) => logs.push(m));
  expect(ok).toBe(true);
  expect(created).toHaveLength(0);
  expect(git(cloneDir, ["branch", "--list", "agent/security-hardening-*"]).trim()).toBe("");
});

test("allowlist PR is still opened when no open PR exists", async () => {
  const cloneDir = repoWithOrigin();
  const { gh, created } = fakeGh([]);
  const ok = await applyAllowlistLocally(gh, REPO, [FINDING], cloneDir, "", () => {});
  expect(created).toHaveLength(1);
  expect(created[0].title).toBe(TITLE);
  expect(ok).toBe(true);
  // #183: ocorrência exata via fingerprint em .gitleaksignore, listada no corpo do PR.
  expect(readFileSync(join(cloneDir, ".gitleaksignore"), "utf8")).toContain("abc123def456:cfg/app.ts:generic-api-key:3");
  expect(created[0].body).toContain("abc123def456:cfg/app.ts:generic-api-key:3");
});
