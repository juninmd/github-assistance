/**
 * Telegram throttle + dedupe state (shared by every notifier instance in a process).
 *
 * - Rate limit: minimum interval between sends, plus a rolling burst cap, so a
 *   burst of agent reports cannot trip Telegram's 429s.
 * - Dedupe: the same normalized message is suppressed inside the window,
 *   which stops repeated hourly "repo not found" / "branch delete failed" alerts.
 * - Quiet: low-priority messages are held for a short digest window and merged
 *   into a single digest instead of one message each.
 *
 * State is in-memory on purpose: the long-lived webhook server is the main sender,
 * and CronJob runs are short-lived (their dedupe simply does not persist).
 */
import { createHash } from "node:crypto";
import { getLogger } from "../utils/logger.ts";

const log = getLogger("telegram-throttle");

const intEnv = (name: string, def: number): number => {
  const n = parseInt(process.env[name] ?? "", 10);
  return Number.isNaN(n) || n < 0 ? def : n;
};
const boolEnv = (name: string, def: boolean): boolean => {
  const v = process.env[name]?.trim().toLowerCase();
  return v == null || v === "" ? def : ["1", "true", "yes", "on"].includes(v);
};

export const throttleConfig = () => ({
  minIntervalMs: intEnv("TELEGRAM_MIN_INTERVAL_SECONDS", 3) * 1000,
  burstMax: intEnv("TELEGRAM_BURST_MAX", 20),
  burstWindowMs: 60_000,
  dedupeTtlMs: intEnv("TELEGRAM_DEDUP_TTL_SECONDS", 6 * 3600) * 1000,
  quietMs: intEnv("TELEGRAM_DIGEST_WINDOW_SECONDS", 3600) * 1000,
});

export type Priority = "critical" | "attention" | "info";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class SafeSender {
  private lastSentAt = 0;
  private sentAt: number[] = [];
  private seen = new Map<string, number>();
  private chain: Promise<void> = Promise.resolve();
  private digest: string[] = [];
  private digestTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private post: (text: string) => Promise<boolean>,
    private opts: {
      delayDate?: () => number;
      sleep?: (ms: number) => Promise<void>;
      config?: ReturnType<typeof throttleConfig>;
    } = {},
  ) {}

  private now(): number { return this.opts.delayDate?.() ?? Date.now(); }
  private config() { return this.opts.config ?? throttleConfig(); }
  private wait(ms: number): Promise<void> { return (this.opts.sleep ?? sleep)(ms) as Promise<void>; }
  /** Serialize sends so concurrent agents cannot race past the interval/burst caps. */
  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Hash of punctuation-insensitive text so "Erro: repo.x" and "Erro repo x" still collide. */
  static key(text: string): string {
    return createHash("sha256").update(text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()).digest("hex").slice(0, 24);
  }

  /** Strip volatile bits (timestamps/counts) before dedupe so equal alerts still match. */
  static normalize(text: string): string {
    return text
      .replace(/\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?/g, "<ts>")
      .replace(/\((?:parte\s+)?\d+\s*\/\s*\d+\)/gi, "(n/m)")
      .replace(/<\/?(?:b|i|code|pre|a|u|s)[^>]*>/gi, "")
      .replace(/<[^>]+>/g, (tag: string) => (tag.startsWith("</") ? "" : tag))
      .replace(/\s+/g, " ")
      .trim();
  }

  /** True when an identical message was already sent inside the dedupe window. */
  duplicate(text: string): boolean {
    const cfg = this.config();
    if (cfg.dedupeTtlMs <= 0) return false;
    const k = SafeSender.key(SafeSender.normalize(text));
    const now = this.now();
    const at = this.seen.get(k);
    if (at != null && now - at < cfg.dedupeTtlMs) return true;
    this.seen.set(k, now);
    this.prune(now);
    return false;
  }

  private prune(now: number) {
    const ttl = this.config().dedupeTtlMs || 1;
    for (const [k, at] of this.seen) if (now - at >= ttl) this.seen.delete(k);
    while (this.seen.size > 500) this.seen.delete(this.seen.keys().next().value as string);
  }

  /** Wait until the next slot respects min interval and the rolling burst cap. */
  private async waitSlot(): Promise<void> {
    const cfg = this.config();
    for (;;) {
      const now = this.now();
      this.sentAt = this.sentAt.filter((t) => now - t < cfg.burstWindowMs);
      const sinceLast = now - this.lastSentAt;
      let waitMs = sinceLast < cfg.minIntervalMs ? cfg.minIntervalMs - sinceLast : 0;
      if (cfg.burstMax > 0 && this.sentAt.length >= cfg.burstMax) {
        waitMs = Math.max(waitMs, this.sentAt[0] + cfg.burstWindowMs - now);
      }
      if (waitMs <= 0) return;
      await this.wait(Math.ceil(waitMs));
    }
  }

  async send(text: string, priority: Priority = "attention"): Promise<boolean> {
    if (priority === "info" && this.config().quietMs > 0) {
      this.digest.push(text);
      this.scheduleDigest();
      return true;
    }
    return this.deliver(text);
  }

  private async deliver(text: string): Promise<boolean> {
    if (SafeSender.key(text) && this.duplicate(text)) {
      log.info("Telegram message suppressed (duplicate)");
      return true;
    }
    return this.serialized(async () => {
      await this.waitSlot();
      const ok = await this.post(text);
      if (ok) { this.lastSentAt = this.now(); this.sentAt.push(this.now()); }
      return ok;
    });
  }

  private scheduleDigest(): void {
    if (this.digestTimer) return;
    this.digestTimer = setTimeout(() => { void this.flushDigest(); }, this.config().quietMs);
    this.digestTimer.unref?.();
  }

  /** One merged message for everything held in the quiet window. */
  async flushDigest(): Promise<boolean> {
    if (this.digestTimer) { clearTimeout(this.digestTimer); this.digestTimer = null; }
    if (!this.digest.length) return true;
    const items = [...this.digest];
    this.digest = [];
    const preview = items.slice(0, 8).join("\n\n");
    const extra = items.length > 8 ? `\n\n<i>…e mais ${items.length - 8} atualizações no período.</i>` : "";
    return this.deliver(`📬 <b>Resumo do período</b> (${items.length} atualizações)\n\n${preview}${extra}`);
  }

  get pendingDigest(): number { return this.digest.length; }
}

let shared: SafeSender | null = null;
/** One process-wide sender so every agent shares the caps (webhook server: up to 6 concurrent jobs). */
export function defaultSender(post: (text: string) => Promise<boolean>): SafeSender {
  return (shared ??= new SafeSender(post));
}
export const resetDefaultSender = () => { shared = null; };

export const telegramQuietEnabled = () => boolEnv("TELEGRAM_QUIET_HOUR", true);
