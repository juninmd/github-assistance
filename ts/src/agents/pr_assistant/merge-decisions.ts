/** Counts merges that skipped a safety net and alerts when unreviewed merges pile up (models likely down). */
import { MergeDecisions, WAIVED_ALERT_THRESHOLD } from "../../insight/decisions.ts";
import { pauseKeyboard } from "../../notifications/telegram-pause.ts";
import type { PR } from "../../github/client.ts";
import type { PRAssistantAgent } from "./agent.ts";

export async function recordMergeDecisions(a: PRAssistantAgent, pr: PR, flags: { waived: boolean; billingBlocked: boolean }, store = new MergeDecisions()): Promise<void> {
  try {
    store.record("merged");
    if (flags.billingBlocked) store.record("billing_blocked");
    if (!flags.waived) return;
    // Alert once per burst: only the merge that reaches the threshold speaks.
    if (store.record("waived") === WAIVED_ALERT_THRESHOLD) {
      await a.telegram.sendMessage(`🔔 <b>PR ASSISTANT — MERGES SEM REVISÃO</b>\n${WAIVED_ALERT_THRESHOLD} merges sem revisão por modelo na última hora (último: <code>${pr.base.repo.full_name}#${pr.number}</code>). Os modelos de revisão parecem indisponíveis.`, "HTML", pauseKeyboard(), "attention");
    }
  } catch (e) { a.log(`Could not record merge decision for PR #${pr.number}: ${e}`, "WARNING"); } finally { store.close(); }
}
