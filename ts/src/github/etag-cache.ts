/** Conditional GETs: a 304 costs no GitHub quota. In-process LRU; every hit is still revalidated with the caller's token. */
type Entry = { etag: string; body: string; headers: [string, string][]; size: number };
const MAX_ENTRY = 512 * 1024, MAX_TOTAL = 32 * 1024 * 1024;
// A single PR is always read in full: `mergeable` is computed in the background and drives merge decisions.
const VOLATILE = /\/pulls\/\d+(\?|$)/;

export class EtagCache {
  private entries = new Map<string, Entry>();
  private total = 0;
  constructor(private maxTotal = MAX_TOTAL, private maxEntry = MAX_ENTRY) {}

  static key(method: string, url: string, accept: string): string | null {
    return method.toUpperCase() === "GET" && !VOLATILE.test(url) ? `${accept} ${url}` : null;
  }
  etag(key: string): string | null { return this.entries.get(key)?.etag ?? null; }

  /** The stored response as a fresh 200, or null when it was evicted while the request was in flight. */
  replay(key: string): Response | null {
    const e = this.entries.get(key);
    if (!e) return null;
    this.entries.delete(key); this.entries.set(key, e);
    return new Response(e.body, { status: 200, headers: e.headers });
  }

  async store(key: string, res: Response): Promise<void> {
    const etag = res.headers.get("etag");
    if (res.status !== 200 || !etag || !(res.headers.get("content-type") ?? "").includes("json")) return;
    const body = await res.clone().text(), size = body.length * 2;
    this.drop(key);
    if (size > this.maxEntry) return;
    const link = res.headers.get("link");
    this.entries.set(key, { etag, body, size, headers: [["content-type", "application/json"], ...(link ? [["link", link] as [string, string]] : [])] });
    this.total += size;
    for (const oldest of this.entries.keys()) { if (this.total <= this.maxTotal) break; this.drop(oldest); }
  }
  private drop(key: string) { const e = this.entries.get(key); if (e) { this.total -= e.size; this.entries.delete(key); } }
}
export const sharedEtagCache = new EtagCache();
