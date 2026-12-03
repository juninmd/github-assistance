/** Discovery and selection of free opencode models (calls the external `opencode` binary; never modifies it). */
import { randomInt } from "node:crypto";
import { run } from "../../utils/proc.ts";

export const PREFERRED_FREE_MODEL = "opencode/deepseek-v4.1-flash-free";
export const DEFAULT_FALLBACK_MODEL = "opencode/big-pickle";
/** Default cloud model (cluster LiteLLM): last resort, used only after free models failed. */
export const DEFAULT_CLOUD_MODEL = "litellm/cloud/auto";
export const cloudModel = () => process.env.OPENCODE_REVIEW_MODEL || DEFAULT_CLOUD_MODEL;
let modelsCache: string[] | null = null;
let forced: string | null = null;

export const setForcedModel = (m: string | null) => { forced = m; };
export const resetModelsCache = () => { modelsCache = null; forced = null; };
const shuffle = <T>(xs: T[]) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };

export async function getFreeOpencodeModels(timeoutSeconds = 20): Promise<string[]> {
  let models: string[];
  if (modelsCache === null) {
    const r = await run([Bun.which("opencode") ?? "opencode", "models"], { timeoutMs: timeoutSeconds * 1000 });
    if (r.code === 0 && r.stdout) {
      const free = r.stdout.split("\n").map((m) => m.trim()).filter((m) => m && (m.endsWith("-free") || m === DEFAULT_FALLBACK_MODEL));
      modelsCache = free.length ? free : [DEFAULT_FALLBACK_MODEL];
      models = [...modelsCache];
    } else models = [DEFAULT_FALLBACK_MODEL]; // transient failure: do not cache, retry on the next call
  } else models = [...modelsCache];
  if (models.includes(PREFERRED_FREE_MODEL)) return [PREFERRED_FREE_MODEL, ...shuffle(models.filter((m) => m !== PREFERRED_FREE_MODEL))];
  return shuffle(models);
}

/** Model for attempt N after `previous` failed: another free model first, cloud/auto once none is left. */
export const nextModel = (free: string[], previous: string, attempt: number): string => {
  if (attempt <= 0) return previous;
  const others = attempt === 1 ? free.filter((m) => m !== previous) : [];
  return others.length ? others[randomInt(others.length)] : cloudModel();
};

/** env OPENCODE_MODEL > forced > preferred free (attempt 0) > another free (attempt 1) > cloud/auto. */
export async function selectFreeOpencodeModel(attempt = 0, previous?: string): Promise<string> {
  if (process.env.OPENCODE_MODEL) return process.env.OPENCODE_MODEL;
  if (forced) return forced;
  const models = await getFreeOpencodeModels();
  const first = previous ?? models[0] ?? DEFAULT_FALLBACK_MODEL;
  return nextModel(models, first, attempt);
}
