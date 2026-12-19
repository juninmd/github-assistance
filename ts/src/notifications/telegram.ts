/** Telegram notifications (HTML parse mode, auto-split, retry). */
import { HttpError, withRetry } from "../utils/retry.ts";
import { getLogger } from "../utils/logger.ts";

const log = getLogger("telegram");
const MD_ESCAPE = /[\\_*[\]()~`>#+\-=|{}.!]/g;
/** Inline buttons only make sense on a message delivered right away, never inside a digest. */
const partsReplyMarkup = (markup: object | undefined, text: string) => (markup && !/Resumo do período/.test(text) ? markup : undefined);

export class TelegramNotifier {
  static MAX_LENGTH = 4096;
  /**
   * When true (default), `sendMessage` goes through the shared throttle:
   * dedupes identical alerts, spaces sends out, and folds low-priority
   * chatter into an hourly digest. Tests and one-off callers may turn it off.
   */
  gated = true;
  constructor(public botToken?: string | null, public chatId?: string | null, public prefix?: string | null) {}
  get enabled() { return !!(this.botToken && this.chatId); }
  static escape = (t?: string | null) => (t ? t.replace(MD_ESCAPE, (c) => `\\${c}`) : "");
  static escapeHtml = (t?: string | null) => (t ? t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") : "");

  async sendMessage(text: string, parseMode = "HTML", replyMarkup?: object, priority?: "critical" | "attention" | "info"): Promise<boolean> {
    if (!this.enabled) return false;
    if (!String(this.chatId).trim()) { log.warning("Telegram chat_id is empty, skipping notification"); return false; }
    if (this.prefix && !text.includes(`<b>${this.prefix}</b>`)) text = `<b>${this.prefix}</b>\n` + text;
    // Throttle + dedupe + digest (shared across instances): identical alerts
    // collapse in the window and low-priority chatter folds into one digest.
    if (!this.gated) return this.postAll(text, parseMode, replyMarkup);
    const { sendThroughGate } = await import("./telegram-gate.ts");
    return sendThroughGate((t, m, r) => this.postAll(t, m ?? parseMode, r), text, { parseMode, replyMarkup: partsReplyMarkup(replyMarkup, text), priority });
  }

  /** Deliver everything held in the digest window right now (process exit, shutdown). */
  async flushDigest(): Promise<boolean> {
    if (!this.enabled) return false;
    const { defaultSender } = await import("./telegram-throttle.ts");
    return defaultSender().flushDigest((t) => this.postAll(t, "HTML"));
  }

  private async postAll(text: string, parseMode: string, replyMarkup?: object): Promise<boolean> {
    const parts = this.split(text);
    let ok = true;
    for (let i = 0; i < parts.length; i++) ok = (await this.post(parts[i], parseMode, i === parts.length - 1 ? replyMarkup : undefined)) && ok;
    return ok;
  }

  private async post(text: string, parseMode: string, replyMarkup?: object): Promise<boolean> {
    const payload: Record<string, unknown> = { chat_id: this.chatId, text, parse_mode: parseMode, disable_web_page_preview: false };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    try {
      return await withRetry(async () => {
        const res = await fetch(`https://api.telegram.org/bot${this.botToken}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(30_000) });
        if (res.ok) return true;
        const body = await res.text();
        if (parseMode && res.status === 400 && body.includes("can't parse entities")) return this.post(text, "", replyMarkup);
        if (res.status === 429) { // honour Telegram's own back-off before the retry
          let wait = 0; try { wait = Number(JSON.parse(body)?.parameters?.retry_after) || 0; } catch { /* plain body */ }
          if (wait > 0) await Bun.sleep(Math.min(wait, 30) * 1000);
        }
        if ([429, 500, 502, 503, 504].includes(res.status)) throw new HttpError(res.status, "telegram");
        log.warning(`Telegram HTTP ${res.status}: send failed`);
        return false;
      }, { baseDelay: 2 });
    } catch { log.warning("Telegram send failed"); return false; }
  }

  async sendPrNotification(pr: any): Promise<void> {
    const e = TelegramNotifier.escapeHtml;
    let body = pr.body || "Sem descrição.";
    if (body.length > 300) body = body.slice(0, TelegramNotifier.safeCut(body, 297)) + "...";
    const text = `🐙 <b>GITHUB ASSISTANCE</b>\n──────────────────────\n🎊 <b>PULL REQUEST MERGEADO!</b>\n\n🏢 <b>Repositório:</b> <code>${e(pr.base.repo.full_name)}</code>\n` +
      `🆔 <b>PR:</b> <code>#${pr.number}</code>\n📌 <b>Título:</b> <b>${e(pr.title)}</b>\n👤 <b>Autor:</b> <code>${e(pr.user.login)}</code>\n\n📖 <b>Descrição:</b>\n<i>${e(body)}</i>\n──────────────────────`;
    await this.sendMessage(text, "HTML", { inline_keyboard: [[{ text: "🔗 Ver PR no GitHub", url: pr.html_url }]] });
  }

  /** Move `cut` back so it never lands inside an HTML tag, an entity (&amp;) or a surrogate pair. */
  static safeCut(s: string, cut: number): number {
    const lt = s.lastIndexOf("<", cut - 1);
    if (lt !== -1 && s.lastIndexOf(">", cut - 1) < lt) cut = lt;
    const amp = s.lastIndexOf("&", cut - 1);
    if (amp !== -1 && cut - amp <= 10 && s.indexOf(";", amp) >= cut) cut = amp;
    const c = s.charCodeAt(cut - 1);
    if (c >= 0xd800 && c <= 0xdbff) cut--;
    return cut > 0 ? cut : Math.max(1, cut);
  }

  split(text: string): string[] {
    const max = TelegramNotifier.MAX_LENGTH;
    if (text.length <= max) return [text];
    const parts: string[] = [];
    let rest = text;
    while (rest) {
      if (rest.length <= max - 50) { parts.push(rest); break; }
      let cut = rest.lastIndexOf("\n", max - 50);
      if (cut === -1) cut = max - 50;
      cut = TelegramNotifier.safeCut(rest, cut);
      parts.push(rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).trimStart();
    }
    return parts.length > 1 ? parts.map((p, i) => `${p}\n\n<i>(parte ${i + 1}/${parts.length})</i>`) : parts;
  }
}
