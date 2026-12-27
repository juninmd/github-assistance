/** CI Health Agent - reports the workflows still broken on each default branch, notifies Telegram and opens remediation PRs (public repos only). */
import { BaseAgent } from "../base-agent.ts";
import { mapLimit } from "../core/utils.ts";
import type { AgentOpts } from "../agent-types.ts";
import { ciHealth } from "../../insight/ci-health.ts";
import { TelegramNotifier } from "../../notifications/telegram.ts";

export type Failure = { repo: string; name: string; branch: string; url: string; conclusion: string; created_at: string };
const DAY = 24 * 3600_000, MAX_LINES = 15;
const ageOf = (at: string, now = Date.now()) => { const d = Math.floor((now - Date.parse(at)) / DAY); return d < 1 ? "nas últimas 24 h" : `há ${d} dia${d > 1 ? "s" : ""}`; };

export async function remediatePipeline(agent: BaseAgent, repo: any, failures: Failure[]): Promise<Record<string, any> | null> {
  const text = failures.map((f) => `- ${f.name} (${f.conclusion}): ${f.url}`).join("\n");
  const instructions = `Repository: ${repo.full_name}\nTask: Fix the GitHub Actions workflows that are still failing on the default branch.\nFailures:\n${text}\n\nRequired process:\n- Apply minimal safe fixes in workflow/config/code related to these failures.\n- Ensure files are valid and consistent.\n- Commit, push, and open a pull request from vibe-code.`;
  try {
    const r = await agent.createOpencodeTask(repo.full_name, instructions, "Fix GitHub Actions failures");
    if (r.status === "task_created") return { repository: repo.full_name, status: "task_created", task_id: r.task_id, task_url: r.task_url };
    return { repository: repo.full_name, status: r.status ?? "failed", error: r.error ?? r.stderr };
  } catch (e: any) { agent.log(`Failed opencode remediation in ${repo.full_name}: ${e?.message ?? e}`, "WARNING"); return null; }
}

export class CIHealthAgent extends BaseAgent {
  /** False inside flow-watch: it only reports, fixes belong to the PR flow. */
  remediate: boolean;
  constructor(o: AgentOpts) { super("ci_health", { ...o, enforceRepositoryAllowlist: false }); this.remediate = o.remediate ?? true; }
  get persona() { return this.getInstructionsSection("## Persona"); }
  get mission() { return this.getInstructionsSection("## Mission"); }

  async run() {
    await this.checkRateLimit();
    const failing: Failure[] = [], byRepo = new Map<string, { repo: any; failures: Failure[] }>();
    let unchecked = 0;
    // Read-only per-repo fetches overlap; results are folded in repo order so output is unchanged.
    const names = await this.getAllowedRepositories();
    const fetched = await mapLimit(names, 8, async (name) => {
      try { const repo = await this.githubClient.getRepo(name); return { name, repo, ci: await ciHealth(this.githubClient, name, repo.default_branch) }; }
      catch (e: any) { this.log(`Failed to inspect CI for ${name}: ${e?.message ?? e}`, "WARNING"); return null; }
    });
    for (const got of fetched) {
      if (!got || got.ci.state === "unknown") unchecked++;
      if (!got?.ci.runs.length) continue;
      const { name, repo, ci } = got;
      const failures = ci.runs.map((run): Failure => ({ repo: repo.full_name, name: run.name, branch: repo.default_branch, url: run.html_url, conclusion: run.conclusion, created_at: run.created_at }));
      failing.push(...failures);
      byRepo.set(name, { repo, failures });
    }
    const fixActions: Record<string, any>[] = [];
    for (const [name, entry] of byRepo) {
      if (!this.remediate || (entry.repo.private ?? true) || !entry.failures.length) continue;
      if (this.simulationMode) { this.log(`[SIMULATION] would remediate ${entry.failures.length} CI failure(s) in ${name}`, "INFO"); continue; }
      try { const a = await remediatePipeline(this, entry.repo, entry.failures); if (a) fixActions.push(a); }
      catch (e: any) { this.log(`Failed remediation for ${name}: ${e?.message ?? e}`, "WARNING"); }
    }
    await this.sendSummary(failing, fixActions, unchecked);
    return { agent: "ci-health", owner: this.targetOwner, failures: failing, fix_actions: fixActions, count: failing.length, unchecked };
  }

  private async sendSummary(failing: Failure[], fixActions: Record<string, any>[], unchecked: number) {
    const esc = TelegramNotifier.escapeHtml;
    const lines = ["🧪 <b>CI HEALTH AGENT</b>", `📅 <code>${esc(new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC")}</code>`, `👤 <b>Owner:</b> <code>${esc(this.targetOwner)}</code>`, "──────────────────────", `❗ <b>Workflows quebrados na branch principal:</b> <code>${failing.length}</code>`];
    const newest = [...failing].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    for (const it of newest.slice(0, MAX_LINES)) lines.push(`${it.conclusion === "timed_out" ? "⏱️" : "❌"} <a href="${esc(it.url)}">${esc(it.repo)}</a> — <i>${esc(it.name)}</i> (${ageOf(it.created_at)})`);
    if (failing.length > MAX_LINES) lines.push(`<i>… e mais ${failing.length - MAX_LINES} workflow(s).</i>`);
    if (unchecked) lines.push(`❔ <b>Repositórios não verificados:</b> <code>${unchecked}</code>`);
    if (fixActions.length) {
      lines.push("──────────────────────", "🔧 <b>Ações de correção iniciadas:</b>");
      for (const a of fixActions.slice(0, 10)) {
        if (a.task_url) lines.push(`  └ <code>${esc(a.repository)}</code>: <a href="${esc(a.task_url)}">task vibe-code</a>`);
        else if (a.status) lines.push(`  └ <code>${esc(a.repository)}</code>: <i>${esc(a.status)}</i>`);
      }
    }
    await this.telegram.sendMessage(lines.join("\n"), "HTML");
  }
}
