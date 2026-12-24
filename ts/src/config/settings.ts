/** Application settings: env/.env > config/features.toml > defaults. Bun loads .env natively. */
import { AGENT_CATALOG } from "../agents/catalog.ts";
import { applyFeaturesFile } from "./features.ts";
import { botAuthActive, initBotAuth } from "../github/bot-auth.ts";

const TRUE = new Set(["1", "true", "yes", "on"]);
const FALSE = new Set(["0", "false", "no", "off"]);
export const SUPPORTED_AI_PROVIDERS = ["gemini", "litellm", "ollama", "openai"] as const;
/** Valid `AUTOMATION_MODE` values (#186). Anything else is a typo, not a mode: fail fast instead of silently observing. */
export const AUTOMATION_MODES = ["observe", "autonomous"] as const;
export function parseAutomationMode(v: string | undefined): string {
  const mode = (v ?? "observe").trim().toLowerCase() || "observe";
  if (!(AUTOMATION_MODES as readonly string[]).includes(mode)) {
    throw new Error(`AUTOMATION_MODE must be one of: ${[...AUTOMATION_MODES].sort().join(", ")}`);
  }
  return mode;
}
export const DEFAULT_LITELLM_API_BASE = "https://litellm.antonio-code.duckdns.org/v1";
export const DEFAULT_OLLAMA_MODEL = "qwen3:1.7b";
export const DEFAULT_MODELS: Record<string, string> = {
  gemini: "gemini-2.5-flash", litellm: "cloud/auto", ollama: DEFAULT_OLLAMA_MODEL, openai: "gpt-4o",
};

type Env = Record<string, string | undefined>;

/** `onInvalid` is the value for unrecognised text ("ture"); defaults to `d`. */
export function parseBool(v: string | undefined, d: boolean, onInvalid: boolean = d): boolean {
  if (v == null) return d;
  const n = v.trim().toLowerCase();
  if (n === "") return d;
  return TRUE.has(n) ? true : FALSE.has(n) ? false : onInvalid;
}
export function parsePositiveInt(v: string | undefined, d: number, name: string): number {
  if (v == null) return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || v.trim() === "") throw new Error(`${name} must be a positive integer`);
  return n;
}
const optInt = (v: string | undefined, name: string) => (v == null || v.trim() === "" ? null : parsePositiveInt(v, 1, name));

export type Settings = {
  githubToken: string; githubOwner: string;
  /** agent name -> enabled (agents with a *_ENABLED toggle; default on). */
  enabled: Record<string, boolean>;
  enableAi: boolean; repositoryAllowlistPath: string; agentRunIntervalHours: number;
  geminiApiKey: string | null; openaiApiKey: string | null; litellmApiKey: string | null;
  litellmApiBase: string; aiProvider: string; aiModel: string; ollamaBaseUrl: string; openaiBaseUrl: string;
  telegramBotToken: string | null; telegramChatId: string | null;
  githubAppId: number | null; githubInstallationId: number | null; githubAppPrivateKeyPath: string | null;
  githubWebhookSecret: string | null; adminApiToken: string | null; dashboardEnabled: boolean; dashboardAuthUser: string | null;
  webhookDatabasePath: string; automationMode: string; webhookPurgeEnabled: boolean;
  webhookRetentionDays: number; webhookPurgeIntervalSeconds: number;
  queuePurgeEnabled: boolean; queueRetentionDays: number;
  workerEnabled: boolean; queuePollIntervalSeconds: number; queueLeaseSeconds: number;
  queueMaxAttempts: number; queueBackoffSeconds: number; maxConcurrentWorkers: number; simulationMode: boolean;
  autonomyPolicyPath: string; prioritiesPath: string;
};

function resolveAi(env: Env, enableAi: boolean): [string, string] {
  let provider = (env.AI_PROVIDER ?? "litellm").trim().toLowerCase() || "litellm";
  if (!(SUPPORTED_AI_PROVIDERS as readonly string[]).includes(provider)) {
    if (enableAi) throw new Error(`AI_PROVIDER must be one of: ${[...SUPPORTED_AI_PROVIDERS].sort().join(", ")}`);
    provider = "litellm";
  }
  const def = DEFAULT_MODELS[provider] ?? "cloud/auto";
  let model = env.AI_MODEL;
  if (!model?.trim() && provider === "ollama") model = env.OLLAMA_MODEL;
  return [provider, (model || def).trim() || def];
}

export async function settingsFromEnv(env: Env = process.env): Promise<Settings> {
  applyFeaturesFile(undefined, env);
  const appId = optInt(env.GITHUB_APP_ID, "GITHUB_APP_ID");
  const instId = optInt(env.GITHUB_INSTALLATION_ID, "GITHUB_INSTALLATION_ID");
  const keyPath = env.GITHUB_APP_PRIVATE_KEY_PATH?.trim() || null;
  // App identity wins over any PAT so comments/reviews never appear as the owner.
  const token = (await initBotAuth(env, appId, instId, keyPath)) ?? (env.GITHUB_TOKEN || env.GH_PAT);
  if (!botAuthActive()) {
    // Without the App every comment, review and merge is attributed to the PAT's owner.
    if (parseBool(env.REQUIRE_BOT_IDENTITY, false)) throw new Error("REQUIRE_BOT_IDENTITY is set but GITHUB_APP_ID, GITHUB_INSTALLATION_ID and GITHUB_APP_PRIVATE_KEY_PATH are not configured");
    console.warn("[WARNING] GitHub App not configured: comments, reviews and merges will be posted as the PAT owner. Set GITHUB_APP_* (or REQUIRE_BOT_IDENTITY=true to fail fast).");
  }
  if (!token) throw new Error("GITHUB_TOKEN environment variable is required");
  const enableAi = parseBool(env.ENABLE_AI, false);
  const [aiProvider, aiModel] = resolveAi(env, enableAi);
  const enabled: Record<string, boolean> = {};
  for (const s of AGENT_CATALOG) if (s.toggleEnv) enabled[s.name] = parseBool(env[s.toggleEnv], true);
  const pi = (n: string, d: number) => parsePositiveInt(env[n], d, n);
  return {
    githubToken: token, githubOwner: env.GITHUB_OWNER?.trim() || "juninmd",
    enabled, enableAi, repositoryAllowlistPath: env.REPOSITORY_ALLOWLIST_PATH ?? "config/repositories.json",
    agentRunIntervalHours: pi("AGENT_RUN_INTERVAL_HOURS", 24),
    geminiApiKey: env.GEMINI_API_KEY ?? null, openaiApiKey: env.OPENAI_API_KEY ?? null, litellmApiKey: env.LITELLM_API_KEY ?? null,
    litellmApiBase: env.LITELLM_API_BASE ?? DEFAULT_LITELLM_API_BASE, aiProvider, aiModel,
    ollamaBaseUrl: env.OLLAMA_BASE_URL ?? "http://localhost:11434", openaiBaseUrl: env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
    telegramBotToken: env.TELEGRAM_BOT_TOKEN || env.telegram_bot_token || null,
    telegramChatId: env.TELEGRAM_CHAT_ID || env.telegram_chat_id || null,
    githubAppId: appId, githubInstallationId: instId, githubAppPrivateKeyPath: keyPath,
    githubWebhookSecret: env.GITHUB_WEBHOOK_SECRET ?? null, adminApiToken: env.ADMIN_API_TOKEN || null,
    dashboardEnabled: parseBool(env.DASHBOARD_ENABLED, true),
    dashboardAuthUser: env.DASHBOARD_AUTH_USER?.trim().toLowerCase() || null,
    webhookDatabasePath: env.WEBHOOK_DATABASE_PATH ?? "data/webhooks.db",
    automationMode: parseAutomationMode(env.AUTOMATION_MODE),
    webhookPurgeEnabled: parseBool(env.WEBHOOK_PURGE_ENABLED, true),
    webhookRetentionDays: pi("WEBHOOK_RETENTION_DAYS", 3), webhookPurgeIntervalSeconds: pi("WEBHOOK_PURGE_INTERVAL_SECONDS", 21600),
    queuePurgeEnabled: parseBool(env.QUEUE_PURGE_ENABLED, true), queueRetentionDays: pi("QUEUE_RETENTION_DAYS", 30),
    workerEnabled: parseBool(env.WORKER_ENABLED, true), queuePollIntervalSeconds: pi("QUEUE_POLL_INTERVAL_SECONDS", 15),
    queueLeaseSeconds: pi("QUEUE_LEASE_SECONDS", 300), queueMaxAttempts: pi("QUEUE_MAX_ATTEMPTS", 3),
    queueBackoffSeconds: pi("QUEUE_BACKOFF_SECONDS", 60), maxConcurrentWorkers: pi("MAX_CONCURRENT_WORKERS", 1),
    simulationMode: parseBool(env.SIMULATION_MODE, false, true), // a typo must not turn a dry run into live writes
    autonomyPolicyPath: env.AUTONOMY_POLICY_PATH ?? "", prioritiesPath: env.PRIORITIES_PATH ?? "config/priorities.json",
  };
}
