#!/usr/bin/env bun
/** One-off: create a missing README.md / AGENTS.md in the owner's repos using a local Ollama model (requires ENABLE_AI=true). */
import { GithubClient } from "../src/github/client.ts";
import { documentRepo } from "./missing-docs.ts";

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434/api/generate", MODEL = process.env.DOCS_MODEL ?? "gemma3:1b";
async function generate(prompt: string): Promise<string> {
  try {
    const res = await fetch(OLLAMA_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: MODEL, prompt, stream: false }), signal: AbortSignal.timeout(180_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return String(((await res.json()) as any).response ?? "").trim();
  } catch (e) { console.log(`Error communicating with Ollama: ${e}`); return ""; }
}
if (!["1", "true", "yes", "on"].includes((process.env.ENABLE_AI ?? "false").toLowerCase())) { console.log("Skipping AI documentation generation (ENABLE_AI is false)."); process.exit(0); }
const token = process.env.GITHUB_TOKEN;
if (!token) { console.log("Error: GITHUB_TOKEN is not set."); process.exit(1); }
const gh = new GithubClient(token), owner = (process.env.GITHUB_OWNER ?? "juninmd").trim().toLowerCase();
const me = await gh.getAuthenticatedLogin();
if (me.trim().toLowerCase() !== owner) { console.log(`Error: authenticated user '${me}' does not match GITHUB_OWNER '${owner}'.`); process.exit(1); }
const repos: any[] = await gh.paginate("/user/repos?affiliation=owner");
for (const repo of repos) {
  if ((repo.owner?.login ?? repo.full_name.split("/")[0]).toLowerCase() !== owner || repo.archived) continue;
  console.log(`Checking repository: ${repo.full_name}`);
  await documentRepo(repo, {
    getContents: (r, p) => gh.getContents(r, p),
    listContents: (r, p) => gh.listContents(r, p),
    put: (p, body) => gh.put(p, body),
    generate,
    log: (m) => console.log(m),
  });
}
