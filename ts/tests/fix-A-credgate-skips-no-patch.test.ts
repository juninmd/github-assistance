import { expect, test } from "bun:test";
import * as cg from "../src/agents/pr_assistant/credential-gate.ts";
import type { GithubClient, PR } from "../src/github/client.ts";

const pr = { number: 9, head: { sha: "headsha", repo: { full_name: "o/r" } }, base: { repo: { full_name: "o/r" } } } as unknown as PR;
const SECRET = `TOKEN = '${"ghp_" + "A".repeat(36)}'`;
const gh = (files: any[], contents: (path: string) => any) =>
  ({ getFiles: async () => files, getContents: async (_repo: string, path: string) => contents(path) }) as unknown as GithubClient;

test("a file GitHub returns without a patch is read at head and its secret is caught", async () => {
  const client = gh([{ filename: "cfg/keys.txt", status: "added", additions: 900 }], () => ({ path: "cfg/keys.txt", sha: "b", content: SECRET }));
  expect(cg.credentialVerdict(await cg.prAddedText(client, pr))).not.toBeNull();
});

test("an unreadable file without a patch fails closed instead of being skipped", async () => {
  const client = gh([{ filename: "cfg/big.bin", status: "added", additions: 900 }], () => null);
  await expect(cg.prAddedText(client, pr)).rejects.toThrow();
});

test("a removed file without a patch adds nothing to scan", async () => {
  const client = gh([{ filename: "old.txt", status: "removed" }], () => { throw new Error("must not read a removed file"); });
  expect(await cg.prAddedText(client, pr)).toBe("");
});
