/** Remembers the SHA of every branch the cleaner deletes, so a mistaken deletion can be undone for 30 days. */
import { createHash } from "node:crypto";
import type { Database } from "bun:sqlite";
import { getLogger } from "../utils/logger.ts";
import { openSideDb, sideDbPath } from "../utils/side-db.ts";

const log = getLogger("branch-deletions");
const KEEP_MS = 30 * 24 * 3_600_000;
export type DeletedBranch = { id: string; repo: string; branch: string; sha: string };

export const branchDeletionId = (repo: string, branch: string, sha: string) => createHash("sha256").update(`${repo}#${branch}@${sha}`).digest("hex").slice(0, 10);

export class BranchDeletions {
  private db: Database | null = null;
  constructor(path = sideDbPath("branch-deletions.db")) {
    try { this.db = openSideDb(path, "CREATE TABLE IF NOT EXISTS branch_deletions (id TEXT PRIMARY KEY, repo TEXT NOT NULL, branch TEXT NOT NULL, sha TEXT NOT NULL, ts REAL NOT NULL, restored INTEGER NOT NULL DEFAULT 0)"); }
    catch (e) { log.warning("Branch deletion log unavailable", { error: String((e as Error)?.message ?? e) }); }
  }
  /** Returns the restore id, or null when the log is unavailable (the caller must then not promise a restore). */
  record(repo: string, branch: string, sha: string, now = Date.now()): string | null {
    if (!this.db) return null;
    try {
      const id = branchDeletionId(repo, branch, sha);
      this.db.query("INSERT INTO branch_deletions (id, repo, branch, sha, ts) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET ts = excluded.ts, restored = 0").run(id, repo, branch, sha, now);
      this.db.query("DELETE FROM branch_deletions WHERE ts < ?").run(now - KEEP_MS);
      return id;
    } catch (e) { log.warning("Could not log deleted branch", { error: String((e as Error)?.message ?? e) }); return null; }
  }
  get(id: string): (DeletedBranch & { restored: boolean }) | null {
    const r = this.db?.query("SELECT id, repo, branch, sha, restored FROM branch_deletions WHERE id = ?").get(id) as any;
    return r ? { ...r, restored: !!r.restored } : null;
  }
  markRestored(id: string): void { this.db?.query("UPDATE branch_deletions SET restored = 1 WHERE id = ?").run(id); }
  close(): void { try { this.db?.close(); } catch { /* already closed */ } }
}
