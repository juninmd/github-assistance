/** Tells a finished review from a progress note: an answer that never looked at the diff must not approve (or block) a PR. */
import { SKILL_TOOLS, type RunTrace } from "../opencode/trace.ts";
import { REQUEST_CHANGES, isCritical, type ReviewVerdict } from "./review-verdict.ts";

/** Announces work still to do ("Início da análise", "vou analisar o diff agora") or says there was no diff to read. */
const PROGRESS = /^\s*(in[ií]cio d[ae] (an[aá]lise|revis[aã]o))|(?<!["“'`])\b(vou (analisar|revisar|ler|verificar)|aguardando (a |o )?(leitura|diff|an[aá]lise)|(an[aá]lise|revis[aã]o) em andamento|necess[aá]rio (investigar|confirmar) (os )?arquivos|diff n[aã]o (foi )?enviado)(?![\p{L}])|\bnada a avaliar\W*$/iu;
/** The final-report line of the owner's global AGENTS.md ("2 PRs prontas · testes locais ok"), echoed as if it were a review. */
const REPORT_ECHO = /\bPRs? pront[oa]s?\b.*·/i;

/** Why this verdict cannot be used, or "" when it reads as a finished review. */
export function incompleteReason(v: ReviewVerdict, trace: Pick<RunTrace, "structured" | "tools"> | null, diffInPrompt = false): string {
  // A blocking claim is never discarded here: grounding and the verifier check it against the real code.
  if (isCritical(v)) return "";
  if (!diffInPrompt && trace?.structured && trace.tools.every((t) => SKILL_TOOLS.has(t))) return "no command or file read, so the diff was never read";
  if (REPORT_ECHO.test(v.summary)) return "summary echoes the AGENTS.md report template";
  if (v.findings.length) return "";
  if (v.verdict === REQUEST_CHANGES) return "requests changes without any finding";
  if (!v.summary) return "no summary and no finding";
  return PROGRESS.test(v.summary) ? "progress note instead of a review" : "";
}
