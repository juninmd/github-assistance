/** Counts merges that skipped a safety net and alerts when unreviewed merges pile up (models likely down). */
import { MergeDecisions, WAIVED_ALERT_THRESHOLD } from "../../insight/decisions.ts";
import { pauseKeyboard } from "../../notifications/telegram-pause.ts";
import type { PR } from "../../github/client.ts";
import type { PRAssistantAgent } from "./agent.ts";

export async function recordMergeDecisions(a: PRAssistantAgent, pr: PR, flags: { waived: boolean; billingBlocked: boolean; sha?: string | null }, store = new MergeDecisions()): Promise<void> {
  try {
    const prRef = `${pr.base.repo.full_name}#${pr.number}`, sha = flags.sha ?? pr.head?.sha ?? undefined;
    store.record("merged", { prRef, sha, reason: flags.waived ? "revisão dispensada: modelos indisponíveis" : "aprovado e mergeado" });
    if (flags.billingBlocked) store.record("billing_blocked", { prRef, sha, reason: "GitHub Actions bloqueado por billing" });
    if (!flags.waived) return;
    // Alert once per burst: only the merge that reaches the threshold speaks.
    if (store.record("waived", { prRef, sha, reason: "modelos de revisão indisponíveis" }) === WAIVED_ALERT_THRESHOLD) {
      const refs = store.recent(WAIVED_ALERT_THRESHOLD, "waived", Date.now() - 3_600_000).map((r) => `• <code>${r.pr_ref ?? "?"}</code>`).join("\n");
      await a.telegram.sendMessage(`🔔 <b>PR ASSISTANT — MERGES SEM REVISÃO</b>\n${WAIVED_ALERT_THRESHOLD} merges sem revisão por modelo na última hora:\n${refs}\nOs modelos de revisão parecem indisponíveis.`, "HTML", pauseKeyboard(), "attention");
    }
  } catch (e) { a.log(`Could not record merge decision for PR #${pr.number}: ${e}`, "WARNING"); } finally { store.close(); }
}
