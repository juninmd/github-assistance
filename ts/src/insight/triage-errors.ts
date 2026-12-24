/** Normalize, redact and classify queue error messages for triage. */
import { redactSecrets } from "../utils/secure-git.ts";

export type ErrorCategory = "billing" | "auth" | "rate_limit" | "security" | "conflict" | "policy" | "timeout" | "transient" | "ai" | "checks" | "other";
export type CategoryInfo = { label: string; action: string; retryable: boolean };

export const CATEGORIES: Record<ErrorCategory, CategoryInfo> = {
  billing: { label: "Cobrança", action: "Resolver cobrança/spending limit na conta GitHub (não é problema de código)", retryable: false },
  auth: { label: "Autenticação", action: "Conferir credenciais e instalação do GitHub App antes de reprocessar", retryable: false },
  rate_limit: { label: "Rate limit", action: "Aguardar a janela do GitHub ou reduzir a concorrência", retryable: true },
  security: { label: "Segurança", action: "Revisar o achado de segurança antes de tentar de novo", retryable: false },
  conflict: { label: "Conflito", action: "Resolver o conflito de merge na branch do PR", retryable: false },
  policy: { label: "Política", action: "Garantir AGENTS.md no repositório (repo-standards) e reprocessar", retryable: false },
  timeout: { label: "Timeout", action: "Investigar lentidão/dependência externa e reprocessar", retryable: true },
  transient: { label: "Transitória", action: "Falha temporária de API/rede: reprocessar os jobs", retryable: true },
  ai: { label: "IA", action: "Verificar o provedor/modelo de IA e reprocessar", retryable: true },
  checks: { label: "Checks", action: "Corrigir testes/build/lint que falharam no PR", retryable: false },
  other: { label: "Outros", action: "Investigar a mensagem e reprocessar após corrigir a causa", retryable: false },
};

const RULES: [ErrorCategory, RegExp][] = [
  ["billing", /billing|spending limit|payment|pagamento/i],
  ["rate_limit", /rate limit|too many requests|\b429\b/i],
  ["auth", /unauthorized|forbidden|bad credentials|authentication|auth failed|\b40[13]\b/i],
  ["security", /gitleaks|vulnerab|secret|credential|sast/i],
  ["conflict", /merge[_ ]conflict|conflicts?\b|cannot be updated|not mergeable/i],
  ["policy", /agents\.md|agents_md|policy|pol[ií]tica/i],
  ["timeout", /timed out|timeout|deadline exceeded|etimedout/i],
  ["transient", /bad gateway|service unavailable|connection reset|econn|network|fetch failed|lease expired|\b50[0234]\b/i],
  ["ai", /opencode|litellm|\bllm\b|openai|gemini|ollama|\bmodel\b/i],
  ["checks", /\bci\b|\bchecks?\b|\btests?\b|\bspecs?\b|assert|\bbuild\b|\blint\b|\btypecheck\b|\btsc\b/i],
];

export function classifyError(text: string): ErrorCategory {
  for (const [category, re] of RULES) if (re.test(text)) return category;
  return "other";
}

const URL_RE = /https?:\/\/[^\s)'"<>]+/gi;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const SHA_RE = /\b[0-9a-f]{7,40}\b/gi;
const PATH_RE = /(?:\/[\w.@+-]+){2,}/g;
const NUM_RE = /\b\d+(?:\.\d+)?\b/g;

/** Redacted one-line error safe to print in reports. */
export function redactError(raw?: string | null): string {
  const s = redactSecrets(String(raw ?? "")).replace(/\s+/g, " ").trim();
  return s || "(sem mensagem de erro)";
}

/** Stable signature: tokens, paths, URLs, SHAs and numbers become placeholders so equal causes group together. */
export function normalizeError(raw?: string | null): string {
  return redactError(raw)
    .replace(URL_RE, "<url>")
    .replace(UUID_RE, "<id>")
    .replace(SHA_RE, "<sha>")
    .replace(PATH_RE, "<path>")
    .replace(NUM_RE, "N")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "(sem mensagem de erro)";
}
