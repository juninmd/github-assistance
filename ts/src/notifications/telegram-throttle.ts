/**
 * Telegram throttle + dedupe + digest (shared by every notifier instance).
 *
 * - Rate limit: minimum interval between sends, plus a rolling burst cap, so a
 *   burst of agent reports cannot trip Telegram's 429s.
 * - Dedupe: the same normalized message is suppressed inside the window,
 *   which stops repeated hourly "repo not found" / "branch delete failed" alerts.
 * - Quiet: low-priority messages are held for a digest window and merged
 *   into a single digest instead of one message each.
 *
 * State lives in telegram-throttle-store.ts (SQLite next to the webhook DB),
 * so short-lived CronJob runs dedupe against the same alerts as the webhook
 * server instead of re-sending them every schedule tick.
 */
import { createHash } from "node:crypto";
import { getLogger } from "../utils/logger.ts";
import { openThrottleStore, type ThrottleStore } from "./telegram-throttle-store.ts";
import { isPaused } from "../insight/pause.ts";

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
export type PostFn = (text: string) => Promise<boolean>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class SafeSender {
  private chain: Promise<void> = Promise.resolve();
  private digestTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPost: PostFn | null = null;
  readonly store: ThrottleStore;

  constructor(private opts: {
    delayDate?: () => number;
    sleep?: (ms: number) => Promise<void>;
    config?: ReturnType<typeof throttleConfig>;
    statePath?: string | false;
    store?: ThrottleStore;
  } = {}) {
    this.store = opts.store ?? openThrottleStore(opts.statePath);
    // Items queued by earlier (short-lived) processes still need their flush.
    if (this.store.digestCount() > 0) this.scheduleDigest();
  }

  close(): void {
    if (this.digestTimer) clearTimeout(this.digestTimer);
    this.digestTimer = null;
    this.store.close();
  }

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

  /** True when an identical message was already sent inside the dedupe window (read-only). */
  private isDuplicate(text: string): boolean {
    const cfg = this.config();
    if (cfg.dedupeTtlMs <= 0) return false;
    const at = this.store.seenAt(SafeSender.key(SafeSender.normalize(text)));
    return at != null && this.now() - at < cfg.dedupeTtlMs;
  }
  /** Record the dedupe entry only after the message was really delivered. */
  private markSeen(text: string, now = this.now()): void {
    const cfg = this.config();
    if (cfg.dedupeTtlMs <= 0) return;
    const k = SafeSender.key(SafeSender.normalize(text));
    this.store.recordSeen(k, now);
    this.store.pruneSeen(now - cfg.dedupeTtlMs);
  }
  /** Backwards-compatible check-and-record helper. */
  duplicate(text: string): boolean {
    if (this.isDuplicate(text)) return true;
    this.markSeen(text);
    return false;
  }

  /** Wait until the next slot respects min interval and the rolling burst cap. */
  private async waitSlot(): Promise<void> {
    const cfg = this.config();
    for (;;) {
      const now = this.now();
      const sent = cfg.burstMax > 0 ? this.store.sendsSince(now - cfg.burstWindowMs) : [];
      const last = this.store.lastSend();
      let waitMs = last && now - last < cfg.minIntervalMs ? cfg.minIntervalMs - (now - last) : 0;
      if (cfg.burstMax > 0 && sent.length >= cfg.burstMax) {
        waitMs = Math.max(waitMs, sent[0] + cfg.burstWindowMs - now);
      }
      if (waitMs <= 0) return;
      await this.wait(Math.ceil(waitMs));
    }
  }

  async send(text: string, priority: Priority = "attention", post?: PostFn): Promise<boolean> {
    if (post) this.lastPost = post;
    if (priority === "info" && this.config().quietMs > 0) {
      this.store.digestPush(text, this.now());
      this.scheduleDigest();
      return true;
    }
    if (!post) { log.warning("Telegram send skipped: no poster bound"); return false; }
    return this.deliver(text, post);
  }

  private async deliver(text: string, post: PostFn): Promise<boolean> {
    return this.serialized(async () => {
      if (this.isDuplicate(text)) {
        log.info("Telegram message suppressed (duplicate)");
        return true;
      }
      await this.waitSlot();
      const ok = await post(text);
      if (ok) {
        const now = this.now();
        this.store.recordSend(now);
        this.markSeen(text, now);
      }
      return ok;
    });
  }

  private scheduleDigest(): void {
    if (this.digestTimer) return;
    this.digestTimer = setTimeout(() => { this.digestTimer = null; void this.flushDigest(); }, this.config().quietMs);
    this.digestTimer.unref?.();
  }

  /** One merged message for everything held in the quiet window (across processes). */
  async flushDigest(post?: PostFn): Promise<boolean> {
    if (isPaused()) { log.info("Telegram digest flush skipped: bot paused"); return false; }
    if (this.digestTimer) { clearTimeout(this.digestTimer); this.digestTimer = null; }
    const items = this.store.digestTakeAll();
    if (!items.length) return true;
    const restore = () => {
      const now = this.now();
      for (const t of items) this.store.digestPush(t, now);
      this.scheduleDigest();
      return false;
    };
    const poster = post ?? this.lastPost;
    if (!poster) return restore();
    if (post) this.lastPost = post;
    const preview = items.slice(0, 8).join("\n\n");
    const extra = items.length > 8 ? `\n\n<i>…e mais ${items.length - 8} atualizações no período.</i>` : "";
    const ok = await this.deliver(`📬 <b>Resumo do período</b> (${items.length} atualizações)\n\n${preview}${extra}`, poster);
    return ok ? true : restore();
  }

  get pendingDigest(): number { return this.store.digestCount(); }
}

let shared: SafeSender | null = null;
/** One process-wide sender so every agent shares the caps (webhook server: up to 6 concurrent jobs). */
export function defaultSender(): SafeSender {
  return (shared ??= new SafeSender());
}
export const resetDefaultSender = () => { shared?.close(); shared = null; };

export const telegramQuietEnabled = () => boolEnv("TELEGRAM_QUIET_HOUR", true);
