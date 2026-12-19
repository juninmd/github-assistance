/** Secret Remover - classifies scanner findings with AI and remediates (history rewrite or gitleaks allowlist). */
import { BaseAgent } from "../base-agent.ts";
import { makeAi, type AgentOpts } from "../agent-types.ts";
import { FindingProcessor } from "./processor.ts";
import { ApprovalGate, TelegramApprovals } from "./approval.ts";
import { findLatestResults } from "./utils.ts";
import { sendErrorNotification } from "./telegram-summary.ts";
import { TelegramNotifier } from "../../notifications/telegram.ts";
import { redactSecrets } from "../../utils/secure-git.ts";

const RESULTS_GLOB = "results/security-scanner_*.json";
const MAX_FINDINGS_PER_RUN = 300; // guard against runaway AI calls

export class SecretRemoverAgent extends BaseAgent {
  processor: FindingProcessor;
  private scanResults: Record<string, any> | null;
  private telegramApprovals: { poll(): Promise<Set<string>> };
  private approved = new Set<string>();
  constructor(o: AgentOpts) {
    super("secret_remover", { ...o, enforceRepositoryAllowlist: false });
    // A blank env value (e.g. from an empty ConfigMap key) means "not set", not an empty provider or model.
    const env = (k: string) => process.env[k]?.trim() || undefined;
    const ai = { ...o.ai, provider: env("SECRET_REMOVER_AI_PROVIDER") ?? o.ai?.provider, model: env("SECRET_REMOVER_AI_MODEL") ?? o.ai?.model };
    this.scanResults = o.scanResults ?? null;
    const approvers = (process.env.TELEGRAM_APPROVER_IDS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    this.telegramApprovals = o.telegramApprovals ?? new TelegramApprovals(this.telegram.botToken, this.telegram.chatId, approvers, this.log);
    const gate = new ApprovalGate(this.githubClient, this.telegram, this.targetOwner, this.approved, this.log);
    this.processor = new FindingProcessor(o.aiClient ?? makeAi(ai).client, this.telegram, this.githubClient, this.log, o.approvalGate === undefined ? gate : o.approvalGate, undefined, this.simulationMode);
  }
  get persona() { return this.getInstructionsSection("## Persona"); }
  get mission() { return this.getInstructionsSection("## Mission"); }

  async run() {
    this.log("Starting Secret Remover workflow");
    if (this.simulationMode) {
      this.log("[SIMULATION] would run the Secret Remover workflow without polling approvals, rewriting history, opening allowlist PRs or notifying", "INFO");
      return { total_repos_processed: 0, actions_taken: [], errors: [], simulation: true, timestamp: new Date().toISOString() };
    }
    const latest = this.scanResults ?? findLatestResults(this.log, RESULTS_GLOB);
    if (!latest) {
      const msg = "No security scanner results found in results/.";
      this.log(msg, "ERROR"); await sendErrorNotification(this.telegram, this.targetOwner, msg);
      return { error: msg };
    }
    const repos: any[] = latest.repositories_with_findings ?? [];
    if (repos.length) for (const id of await this.telegramApprovals.poll()) this.approved.add(id);
    this.log(`Processing ${repos.length} repositories with findings`);
    const actions: any[] = [], errors: any[] = [];
    let count = 0;
    for (const rd of repos) {
      if (count >= MAX_FINDINGS_PER_RUN) { this.log(`Reached max findings limit (${MAX_FINDINGS_PER_RUN}), stopping`); break; }
      const findings = (rd.findings as any[]).slice(0, MAX_FINDINGS_PER_RUN - count);
      count += findings.length;
      try { actions.push(await this.processor.processRepo(rd.repository, findings, rd.default_branch ?? "main")); }
      catch (e: any) {
        // Erros de clone/processo podem carregar comando e URL: mascarar antes
        // de log, results/*.json e Telegram (#178).
        const msg = redactSecrets(String(e?.message ?? e));
        this.log(`Error processing ${rd.repository}: ${msg}`, "ERROR");
        errors.push({ repository: rd.repository, error: msg });
        const esc = TelegramNotifier.escapeHtml;
        await this.telegram.sendMessage(`❌ <b>SECRET REMOVER — ERRO</b>\n──────────────────────\n📦 <b>Repo:</b> <code>${esc(rd.repository)}</code>\n<pre>${esc(msg.slice(0, 300))}</pre>`, "HTML");
      }
    }
    return { total_repos_processed: repos.length, actions_taken: actions, errors, timestamp: new Date().toISOString() };
  }
}
