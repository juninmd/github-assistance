/** Slash commands from the owner's private chat: /status, /pr owner/repo#N, /pausar [horas], /retomar. */
import { explainPr } from "../insight/explain.ts";
import { MAX_PAUSE_HOURS, formatUntil, pauseStore, type PauseStore } from "../insight/pause.ts";
import { queueOverview } from "../queue/overview.ts";
import type { Settings } from "../config/settings.ts";
import { TelegramInbox, type TextMessage } from "./telegram-inbox.ts";

type Creds = { token?: string | null; chatId?: string | null; approverIds: string[] };
type Log = (m: string, level?: string) => void;
const PR_RE = /^[\w.-]+\/[\w.-]+#\d+$/;
export const HELP = "Comandos: /status, /pr dono/repo#N, /pausar [horas], /retomar.";

/** Same rule as the buttons: listed approver ids, else the owner's private chat only. */
export function commandAuthorized(m: TextMessage, approverIds: string[], chatId: string | null | undefined): boolean {
  if (!chatId || String(m.chat?.id ?? "") !== String(chatId) || m.chat?.type !== "private") return false;
  return approverIds.length === 0 || approverIds.includes(String(m.from?.id ?? ""));
}

type Deps = { settings: Pick<Settings, "webhookDatabasePath">; explain?: (ref: string) => Promise<Record<string, any>>; store?: PauseStore };

export async function runCommand(text: string, deps: Deps): Promise<string> {
  const [raw = "", ...args] = text.trim().split(/\s+/);
  const cmd = raw.replace(/@\w+$/, "").toLowerCase(); // "/status@my_bot" in groups-style mentions
  const store = deps.store ?? pauseStore();
  if (cmd === "/status") {
    const p = store.state();
    const o = queueOverview(deps.settings.webhookDatabasePath, { hours: 24 });
    const head = p.paused ? `⏸ Pausado até ${formatUntil(p.until!)}.` : "🟢 Ativo.";
    return `${head} Fila: ${o.backlog.due} pendentes, ${o.backlog.running} rodando, ${o.backlog.retrying} em nova tentativa. Últimas 24 h: ${o.window.succeeded} concluídos, ${o.window.blocked} bloqueados.`;
  }
  if (cmd === "/pr") {
    const ref = args[0] ?? "";
    if (!PR_RE.test(ref)) return "Use: /pr dono/repo#12";
    const r = await (deps.explain ?? ((x: string) => explainPr(deps.settings as Settings, x)))(ref);
    const reasons: string[] = r.reasons ?? [];
    return `${ref}: ${r.merged ? "já mergeado" : r.decision ?? "sem decisão"}.${reasons.length ? ` Motivos: ${reasons.slice(0, 5).join(", ")}.` : ""}`;
  }
  if (cmd === "/pausar") {
    const h = args[0] === undefined ? 1 : Number(args[0]);
    if (!Number.isInteger(h) || h < 1 || h > MAX_PAUSE_HOURS) return `Use: /pausar horas (1 a ${MAX_PAUSE_HOURS}).`;
    return `⏸ Bot pausado até ${formatUntil(store.pause(h))}. Use /retomar para voltar antes.`;
  }
  if (cmd === "/retomar") { store.resume(); return "▶️ Bot retomado."; }
  return HELP;
}

/** Applies pending slash commands. Safe from any poller; unauthorized chats get no reply. */
export async function collectCommands(creds: Creds, deps: Deps, log: Log, fetchFn: typeof fetch = fetch, inboxArg?: TelegramInbox): Promise<void> {
  if (!creds.token || !creds.chatId) return;
  const inbox = inboxArg ?? new TelegramInbox();
  try {
    if (!(await inbox.sync(creds.token, fetchFn))) return;
    for (const m of inbox.takeCommands()) {
      if (!commandAuthorized(m, creds.approverIds, creds.chatId)) continue;
      let reply: string;
      try { reply = await runCommand(m.text, deps); } catch (e: any) { log(`Telegram command failed: ${e?.message ?? e}`, "WARNING"); reply = "Não consegui executar agora."; }
      await fetchFn(`https://api.telegram.org/bot${creds.token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: creds.chatId, text: reply }), signal: AbortSignal.timeout(20_000) }).catch(() => {});
    }
  } catch (e: any) { log(`Telegram commands unavailable: ${e?.message ?? e}`, "WARNING"); } finally { if (!inboxArg) inbox.close(); }
}
