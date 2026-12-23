/**
 * Token counts read from the environment. Accepts "3000000", "3e6" and digit groups
 * ("3_000_000", "3.000.000", "3,000,000"). Anything else, or ≤ 0, is 0 (off), never a
 * tiny cap: parseInt("3.000.000") is 3, which would pause the bot after three tokens.
 */
export function tokenEnv(name: string): number {
  const raw = (process.env[name] ?? "").trim();
  const plain = /^\d{1,3}([._,]\d{3})+$/.test(raw) ? raw.replace(/[._,]/g, "") : raw.replace(/_/g, "");
  const n = Number(plain);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
