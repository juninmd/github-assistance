/** Execution reporting: only alerts go out immediately; successes fold into a digest. */
import { mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { TelegramNotifier } from "../../notifications/telegram.ts";
import { redactSecrets } from "../../utils/secure-git.ts";
import { isFailureResult, isRateLimitedResult } from "./failure.ts";
import { defaultSender, type PostFn } from "../../notifications/telegram-throttle.ts";

export function saveResults(agentName: string, results: Record<string, any>, dir = join(process.cwd(), "results")): string {
  mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15).replace(/^(\d{8})(\d{6}).*/, "$1_$2");
  // Concurrent runs can finish in the same second: keep their files distinct.
  const file = join(dir, `${agentName}_${ts}_${randomBytes(2).toString("hex")}.json`);
  // Defesa em profundidade (#178): results/*.json nunca grava segredo em claro,
  // mesmo se um agente colocar um erro com token no objeto de resultado.
  writeFileSync(file, redactSecrets(JSON.stringify(results, null, 2)));
  console.log(`Results saved to ${file}`);
  return file;
}

const SEP = "─".repeat(22);
// Round first: otherwise 59.5-59.99s prints "60s" instead of "1m00s".
export const formatDuration = (s: number) => { const r = Math.round(s); return r < 60 ? `${r}s` : `${Math.floor(r / 60)}m${String(r % 60).padStart(2, "0")}s`; };
type Esc = (t?: string | null) => string;
const first = (v: unknown, n: number) => redactSecrets(String(v).split("\n")[0]).slice(0, n);

function header(agent: string, r: Record<string, any>, esc: Esc): string[] {
  const m = r._metrics ?? {};
  const lines = ["📋 <b>GITHUB ASSISTANCE REPORT</b>", `🕐 <code>${esc(new Date().toISOString().slice(0, 19).replace("T", " "))}</code>`,
    `🤖 <b>Agente:</b> <code>${esc(agent.replace(/-/g, " ").toUpperCase())}</code>`,
    `⏱️ <b>Duração:</b> <code>${esc(m.duration_seconds != null ? formatDuration(m.duration_seconds) : "-")}</code>`, SEP];
  if (m.success_rate != null) lines.push(`📊 <b>Taxa de sucesso:</b> <code>${Number(m.success_rate).toFixed(0)}%</code>`);
  return lines;
}
function allAgents(r: Record<string, any>, esc: Esc): string[] {
  const lines: string[] = []; let ok = 0, bad = 0;
  for (const [name, res] of Object.entries<any>(r)) {
    if (name.startsWith("_")) continue;
    if (res && isFailureResult(res)) { bad++; lines.push(`❌ <b>${esc(name)}</b>`, `  ↳ ⚠️ <code>${esc(first(res.error ?? `status: ${res.status}`, 100))}</code>`); } else if (isRateLimitedResult(res)) { lines.push(`⏳ <b>${esc(name)}</b> — adiado: cota do GitHub esgotada`); } else { ok++; lines.push(`✅ <b>${esc(name)}</b>`); }
  }
  lines.push(SEP, `📊 <b>Resumo:</b> ✅ <code>${ok}</code> | ❌ <code>${bad}</code>`);
  return lines;
}
function seniorDev(r: Record<string, any>): string[] {
  const n = (k: string) => (r[k] ?? []).length, sec = n("security_tasks"), cicd = n("cicd_tasks"), feat = n("feature_tasks"), debt = n("tech_debt_tasks");
  if (!(sec || cicd || feat || debt)) return [];
  const l = ["\n📝 <b>Tarefas Criadas:</b>"];
  if (sec) l.push(`  🔒 Segurança: <b>${sec}</b>`); if (cicd) l.push(`  🔁 CI/CD: <b>${cicd}</b>`); if (feat) l.push(`  ✨ Features: <b>${feat}</b>`); if (debt) l.push(`  🧹 Débito Técnico: <b>${debt}</b>`);
  return l;
}
function processedFailed(r: Record<string, any>, esc: Esc): string[] {
  const lines: string[] = [];
  const stageList = r.stages && typeof r.stages === "object" ? Object.values<any>(r.stages) : [];
  const sources = stageList.length ? [r, ...stageList] : [r];
  const size = (v: any) => (Array.isArray(v) ? v.length : typeof v === "number" ? v : v && typeof v === "object" ? Object.keys(v).length : 0);
  const processed = sources.reduce((sum, s) => sum + size(s?.processed ?? s?.merged ?? s?.resolved), 0);
  const failedItems = sources.flatMap((s) => {
    const f = s?.failed;
    return Array.isArray(f) ? f : f && typeof f === "object" ? Object.values(f) : [];
  });
  if (processed > 0) lines.push(`\n📦 <b>Itens Processados:</b> <code>${processed}</code>`);
  if (failedItems.length > 0) {
    lines.push(`\n❌ <b>Falhas:</b> <code>${failedItems.length}</code>`);
    for (const x of failedItems.slice(0, 3)) lines.push(`  ↳ <code>${esc((x as any)?.repository ?? "unknown")}</code>: <i>${esc(first((x as any)?.error ?? "unknown", 50))}</i>`);
  }
  return lines;
}
function single(agent: string, r: Record<string, any>, esc: Esc): string[] {
  if (r.error) return ["🚨 <b>STATUS: FALHA CRÍTICA</b>", `❌ <b>Erro:</b> <code>${esc(first(r.error, 250))}</code>`];
  if (isFailureResult(r)) return ["❌ <b>STATUS: FALHA</b>", `📌 <b>Situação:</b> <code>${esc(String(r.status))}</code>`];
  if (isRateLimitedResult(r)) return ["⏳ <b>STATUS: ADIADO</b>", "📌 <b>Motivo:</b> cota da API do GitHub esgotada; continua na próxima execução.", ...processedFailed(r, esc)];
  const devResult = agent === "senior-developer" ? r : agent === "builder" ? r.stages?.code : null;
  return ["✅ <b>STATUS: OPERAÇÃO CONCLUÍDA</b>", ...(devResult ? seniorDev(devResult) : []), ...processedFailed(r, esc)];
}

export const isAlertReport = (agent: string, results: Record<string, any>): boolean => {
  if (agent === "pr-assistant") return false;
  if (agent === "all") return Object.values<any>(results).some((v) => v && typeof v === "object" && isFailureResult(v));
  if (isFailureResult(results)) return true;
  if (results.stages && typeof results.stages === "object") {
    for (const stage of Object.values<any>(results.stages)) {
      if (stage && typeof stage === "object" && (isFailureResult(stage) || (stage.failed?.length ?? 0) > 0 || (typeof stage.failed === "number" && stage.failed > 0))) return true;
    }
  }
  const m = results._metrics ?? {};
  const successRate = m.success_rate != null ? Number(m.success_rate) : null;
  if (successRate != null && Number.isFinite(successRate) && successRate < 100) return true;
  return (results.failed?.length ?? 0) > 0 || (typeof results.failed === "number" && results.failed > 0) || (m.error_count ?? 0) > 0;
};

export async function sendExecutionReport(tg: TelegramNotifier, agent: string, results: Record<string, any>): Promise<void> {
  if (agent === "pr-assistant") return;
  const esc = TelegramNotifier.escapeHtml;
  const text = [...header(agent, results, esc), ...(agent === "all" ? allAgents(results, esc) : single(agent, results, esc))].join("\n");
  // Successes become digest content ("info"); failures/alerts go out now and are deduped by the gate.
  await tg.sendMessage(text, "HTML", undefined, isAlertReport(agent, results) ? "critical" : "info");
}

export const flushTelegramDigest = (post?: PostFn) => defaultSender().flushDigest(post);
