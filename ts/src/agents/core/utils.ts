/** Utilities shared by agents (PR bodies, instructions, labels, owner assignment, git config). */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_LITELLM_API_BASE } from "../../config/settings.ts";
import { run } from "../../utils/proc.ts";
import { contractLabel } from "./agent-contract.ts";
import type { GithubClient, PR } from "../../github/client.ts";

type Log = (msg: string, level?: string) => void;

/** `model: null` omits the line (messages that no AI model produced, e.g. merge notices). */
export function buildOriginMetadata(agentName: string, model: string | null = "opencode"): string {
  return `---\n🤖 **Origem Automatizada**\n- **Agente:** \`${agentName}\`\n${model ? `- **Modelo:** \`${model}\`\n` : ""}- **Repositório de origem:** [github-assistance](https://github.com/juninmd/github-assistance)`;
}
export function buildPrBody(agentName: string, title: string, opencodeOutput: string, model = "opencode"): string {
  const skills = contractLabel();
  return `## 🤖 Alterações aplicadas automaticamente\n\n### O que foi feito\n${title}\n\n### Saída do opencode\n\`\`\`\n${opencodeOutput.slice(0, 1500)}\n\`\`\`\n\n### Evidências\n<!-- Anexe prints (antes/depois), saída de testes ou logs que provem a mudança. -->\n\n${buildOriginMetadata(agentName, model)}${skills ? `\n- **Contrato:** \`${skills}\` (skills + AGENTS.md global)` : ""}`;
}

export const EXECUTION_POLICY_BLOCK = `
# EXECUTION POLICY (mandatory)
- GitHub Actions execution is PROHIBITED. Never create, modify, or reference
  any GitHub Actions workflow (\`.github/workflows/\`, \`on: schedule:\`, \`cron:\`).
- All periodic and event-driven work runs on the Kubernetes cluster
  (CronJobs/Jobs). If a task needs scheduling, delegate it to the central
  cluster orchestrator — never add \`cron\` or \`schedule\` triggers.
- All AI usage goes through the OpenAI-compatible LiteLLM proxy
  (\`${DEFAULT_LITELLM_API_BASE}\`). Do not use other providers.
`;

/** Agent assets (instructions.md, templates) live in src/agents/<package>/ next to the code. */
export const agentDir = (agentName: string) => resolve(import.meta.dir, "..", agentName.replace(/-/g, "_"));
function readOr(file: string, log?: Log, level = "WARNING", what = "file"): string | null {
  if (!existsSync(file)) { log?.(`${what} not found: ${file}`, level); return null; }
  try { return readFileSync(file, "utf8").replace(/\r\n/g, "\n"); } catch (e: any) { log?.(`Error loading ${what}: ${e?.message ?? e}`, "ERROR"); return null; }
}
export const loadInstructions = (agentName: string, log?: Log) => readOr(join(agentDir(agentName), "instructions.md"), log, "WARNING", "Instructions file") ?? "";
const conditionTrue = (v: unknown): boolean => {
  if (v === undefined || v === null || v === false || v === 0 || v === "") return false;
  return !["false", "0", "no", "off"].includes(String(v).trim().toLowerCase());
};
/** Resolve `{{#if key}}...{{/if}}` blocks (inner first, so nesting works); false removes the whole block. */
export function renderConditionals(template: string, vars: Record<string, unknown>): string {
  const INNER = /\{\{#if\s+([A-Za-z0-9_]+)\s*\}\}((?:(?!\{\{#if\s|\{\{\s*\/if\s*\}\})[\s\S])*)\{\{\s*\/if\s*\}\}/g;
  let out = template;
  for (;;) {
    const next = out.replace(INNER, (_m, k: string, body: string) => (conditionTrue(vars[k]) ? body : ""));
    if (next === out) return out;
    out = next;
  }
}
export function loadTaskInstructions(agentName: string, templateName = "task-instructions.md", variables?: Record<string, unknown>, log?: Log): string {
  let t = readOr(join(agentDir(agentName), templateName), log, "ERROR", "Task instructions template");
  if (t === null) return "";
  // Conditionals first, then a single variable pass: inserted values are never re-expanded.
  const vars = variables ?? {};
  t = renderConditionals(t, vars);
  t = t.replace(/\{\{(\w+)\}\}/g, (match, k: string) => (Object.hasOwn(vars, k) ? String(vars[k]) : match));
  return t + EXECUTION_POLICY_BLOCK;
}
export function getInstructionsSection(instructions: string, header: string): string {
  if (!instructions) return "";
  const out: string[] = []; let inSection = false, level = 0, fence = false;
  for (const line of instructions.split("\n")) {
    const s = line.trim();
    if (s.startsWith("```")) fence = !fence; // a '#' inside a code block is not a heading
    const heading = !fence && s.startsWith("#");
    if (heading && s.toLowerCase().includes(header.toLowerCase()) && !inSection) { inSection = true; level = line.split(/\s+/)[0].length; continue; }
    if (inSection) { if (heading && line.split(/\s+/)[0].length <= level) break; out.push(line); }
  }
  return out.join("\n").trim();
}

export async function checkGithubRateLimit(gh: GithubClient, log?: Log): Promise<number> {
  try {
    const { rate } = await gh.get("/rate_limit");
    const pct = rate.limit ? (rate.remaining / rate.limit) * 100 : 0;
    if (pct < 10) log?.(`⚠️ GitHub API rate limit critical: ${rate.remaining}/${rate.limit} (${pct.toFixed(0)}%)`, "WARNING");
    else if (pct < 25) log?.(`GitHub API rate limit low: ${rate.remaining}/${rate.limit} (${pct.toFixed(0)}%)`, "WARNING");
    return rate.remaining;
  } catch (e: any) { log?.(`Could not check rate limit: ${e?.message ?? e}`, "WARNING"); return -1; }
}

export const ROADMAP_LABEL = "roadmap";

/** Create a repository label if missing (case-insensitive). Best-effort. */
export async function ensureLabel(gh: GithubClient, repo: string, name: string, color: string, description = "", log?: Log): Promise<void> {
  try {
    const existing = new Set((await gh.paginate<any>(`/repos/${repo}/labels`)).map((l) => l.name.toLowerCase()));
    if (!existing.has(name.toLowerCase())) await gh.post(`/repos/${repo}/labels`, { name, color, description });
  } catch (e: any) { log?.(`Could not ensure label '${name}': ${e?.message ?? e}`, "WARNING"); }
}

const owner = () => process.env.GITHUB_OWNER ?? "juninmd";
/** Assign an issue/PR to the owner; best-effort, never throws. */
export async function assignOwner(gh: GithubClient, item: PR, login?: string | null, log?: Log): Promise<boolean> {
  const who = login || owner();
  try {
    if ((item.assignees ?? []).some((a: any) => (a.login ?? "").toLowerCase() === who.toLowerCase())) return true;
    const [ok, msg] = await gh.addAssigneeToPr(item, who);
    if (!ok) throw new Error(msg);
    return true;
  } catch (e: any) { log?.(`Could not assign '${who}': ${e?.message ?? e}`, "WARNING"); return false; }
}
/** Request review from the owner unless they authored the PR or are already requested. Never throws. */
export async function requestReviewOwner(gh: GithubClient, item: PR, login?: string | null, log?: Log): Promise<boolean> {
  const who = login || owner();
  try {
    if (typeof item.user?.login === "string" && item.user.login.toLowerCase() === who.toLowerCase()) return false;
    if ((item.requested_reviewers ?? []).some((r: any) => typeof r.login === "string" && r.login.toLowerCase() === who.toLowerCase())) return true;
    const [ok, msg] = await gh.requestReviewerOnPr(item, who);
    if (!ok) throw new Error(msg);
    return true;
  } catch (e: any) { log?.(`Could not request review from '${who}': ${e?.message ?? e}`, "WARNING"); return false; }
}
/** Order-preserving map with at most `limit` calls in flight. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => { for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]!, i); };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
export const issueHasLabel = (issue: PR, name: string) => (issue.labels ?? []).some((l: any) => (typeof l === "string" ? l : l.name).toLowerCase() === name.toLowerCase());

export async function setupGitConfig(dir: string): Promise<void> {
  await run(["git", "config", "user.email", "github-assistance@github.com"], { cwd: dir });
  await run(["git", "config", "user.name", "github-assistance"], { cwd: dir });
}
export const DEFAULT_OPENCODE_MODEL = () => process.env.OPENCODE_MODEL ?? "litellm/cloud/auto";
