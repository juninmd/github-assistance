/** Git operations for Secret Remover: allowlist PR and history rewriting. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, runChecked } from "../../utils/proc.ts";
import { authConfigArgs, disableHooks, gitGuardEnv } from "../../utils/secure-git.ts";
import { assignOwner, buildPrBody, requestReviewOwner } from "../core/utils.ts";
import type { GithubClient } from "../../github/client.ts";

type Log = (m: string, level?: string) => void;
const git = (args: string[], cwd: string, timeoutMs?: number) => runChecked(disableHooks(["git", ...args]), { cwd, timeoutMs, env: gitGuardEnv() });

const repoSlug = (repo: string) => repo.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "");

export function buildSecurityBranch(repo: string, now = new Date()): string {
  const ts = now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return `agent/security-hardening-for-${repoSlug(repo)}-${ts}`;
}

export async function getRemoteUrl(cloneDir: string): Promise<string> {
  try { const r = await run(disableHooks(["git", "remote", "get-url", "origin"]), { cwd: cloneDir, timeoutMs: 10_000, env: gitGuardEnv() }); return r.code === 0 ? r.stdout.trim() : ""; } catch { return ""; }
}

// gitleaks reads allowlist paths as regexes; a literal file name must be escaped to match itself.
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const findingCommit = (f: Record<string, any>) => String(f.full_commit ?? f.commit ?? "");
const findingLine = (f: Record<string, any>) => parseInt(f.line, 10) || 0;

/** Gitleaks fingerprint (`commit:file:rule:line`) for one finding, or null when it cannot be scoped to that occurrence (#183). */
export function findingFingerprint(f: Record<string, any>): string | null {
  const fp = String(f.fingerprint ?? "").trim();
  if (fp) return fp;
  const commit = findingCommit(f), file = String(f.file ?? ""), line = findingLine(f);
  if (commit && file && line > 0) return `${commit}:${file}:${f.rule_id}:${line}`;
  return null;
}

export type AllowlistEntries = { fingerprints: string[]; tomlFindings: Record<string, any>[]; skipped: number };

/**
 * Prefer per-occurrence fingerprints (.gitleaksignore); findings with a commit
 * but no usable fingerprint fall back to a TOML block restricted by `commits=`.
 * Findings with neither are skipped — never a bare rule+path allowlist (#183).
 */
export function buildAllowlistEntries(findings: Record<string, any>[]): AllowlistEntries {
  const fingerprints: string[] = [];
  const seen = new Set<string>();
  const tomlFindings: Record<string, any>[] = [];
  let skipped = 0;
  for (const f of findings) {
    const fp = findingFingerprint(f);
    if (fp) {
      if (!seen.has(fp)) { seen.add(fp); fingerprints.push(fp); }
    } else if (findingCommit(f) && f.file) {
      tomlFindings.push(f);
    } else {
      skipped++;
    }
  }
  return { fingerprints, tomlFindings, skipped };
}

export function buildAllowlistToml(existing: string, findings: Record<string, any>[]): string {
  const blocks: string[] = [];
  for (const f of findings) {
    const commit = findingCommit(f);
    if (!commit || !f.file) continue; // nunca paths sozinho: sem commit não há escopo seguro
    const block = ["[[allowlist]]", `description = ${JSON.stringify(`False positive: ${f.rule_id} in ${f.file}`)}`, `rules = [${JSON.stringify(f.rule_id)}]`, `paths = [${JSON.stringify(`^${escapeRegex(f.file)}$`)}]`, `commits = [${JSON.stringify(commit)}]`].join("\n");
    if (!existing.includes(block) && !blocks.includes(block)) blocks.push(block);
  }
  if (!blocks.length) return existing;
  return (existing.trimEnd() + "\n\n" + blocks.join("\n\n")).trim() + "\n";
}

const simEnabled = () => ["1", "true", "yes", "on"].includes((process.env.SIMULATION_MODE ?? "").trim().toLowerCase());
export async function applyAllowlistLocally(gh: GithubClient, repo: string, findings: Record<string, any>[], cloneDir: string, token: string, log: Log, defaultBranch = "main"): Promise<boolean> {
  if (simEnabled()) { log(`[SIMULATION] would open an allowlist PR for ${repo} (${findings.length} finding(s))`, "INFO"); return false; }
  const toml = join(cloneDir, ".gitleaks.toml");
  const ignorePath = join(cloneDir, ".gitleaksignore");
  const existingToml = existsSync(toml) ? readFileSync(toml, "utf8") : "";
  const existingIgnore = existsSync(ignorePath) ? readFileSync(ignorePath, "utf8") : "";
  const { fingerprints, tomlFindings, skipped } = buildAllowlistEntries(findings);
  if (skipped) log(`Skipped ${skipped} finding(s) without fingerprint/commit for ${repo}: cannot scope an allowlist entry safely`, "WARNING");
  const existingLines = new Set(existingIgnore.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  const newFingerprints = fingerprints.filter((fp) => !existingLines.has(fp));
  const newToml = buildAllowlistToml(existingToml, tomlFindings);
  const tomlChanged = newToml !== existingToml;
  const branch = buildSecurityBranch(repo), title = `Security hardening for ${repo}`;
  try {
    // Gitleaks re-reports the same finding until the allowlist merges; one open PR is enough.
    const prefix = `agent/security-hardening-for-${repoSlug(repo)}-`;
    const open = (await gh.getPulls(repo, { state: "open" })).find((p) => p.title === `[agent/secret_remover] ${title}` || p.head?.ref?.startsWith(prefix));
    if (open) { log(`Allowlist PR already open for ${repo}: ${open.html_url ?? open.number}`); return true; }
    if (!newFingerprints.length && !tomlChanged) {
      if (fingerprints.length || tomlFindings.length) { log(`Allowlist entries already present for ${repo}; nothing to add`); return true; }
      log(`No safely-scopable allowlist entries for ${repo}`, "WARNING");
      return false;
    }
    const changedFiles: string[] = [];
    if (newFingerprints.length) {
      const base = existingIgnore && !existingIgnore.endsWith("\n") ? existingIgnore + "\n" : existingIgnore;
      writeFileSync(ignorePath, base + newFingerprints.join("\n") + "\n");
      changedFiles.push(".gitleaksignore");
    }
    if (tomlChanged) { writeFileSync(toml, newToml); changedFiles.push(".gitleaks.toml"); }
    await git(["checkout", "-b", branch], cloneDir);
    await git(["config", "user.email", "secret-remover@github-assistance"], cloneDir);
    await git(["config", "user.name", "Secret Remover Agent"], cloneDir);
    await git(["add", "--", ...changedFiles], cloneDir);
    const entryCount = newFingerprints.length + tomlFindings.length;
    await git(["commit", "-m", `chore: add gitleaks allowlist (${entryCount} entries)`], cloneDir);
    await git([...authConfigArgs(token), "push", "-u", "origin", branch], cloneDir);
    const listed = [
      ...newFingerprints.map((fp) => `- fingerprint \`${fp}\``),
      ...tomlFindings.map((f) => `- rule \`${f.rule_id}\` in \`${f.file}:${findingLine(f) || "?"}\` @ ${findingCommit(f)}`),
    ];
    const suffix = listed.length > 50 ? `\n- … e mais ${listed.length - 50} entrada(s)` : "";
    const summary = `Added ${entryCount} gitleaks allowlist entrie(s) scoped to the exact occurrence(s):\n${listed.slice(0, 50).join("\n")}${suffix}`;
    const body = buildPrBody("secret_remover", title, summary, "secret-remover");
    const pr = await gh.createPull(repo, { title: `[agent/secret_remover] ${title}`, body, head: branch, base: defaultBranch });
    await assignOwner(gh, pr, undefined, log); await requestReviewOwner(gh, pr, undefined, log);
    log(`Allowlist PR opened for ${repo}: ${pr.html_url}`);
    return true;
  } catch (e: any) { log(`Failed to apply allowlist for ${repo}: git command failed`, "WARNING"); return false; }
}

/** filter-repo and `push --all` only see local branches; a single-branch clone holds just the default one. */
export async function fetchAllBranchesLocally(cloneDir: string): Promise<void> {
  // A checked-out branch cannot be fetch-updated, so detach first; file contents are unchanged.
  await git(["checkout", "--detach"], cloneDir, 30_000);
  await git(["fetch", "origin", "+refs/heads/*:refs/heads/*", "--tags"], cloneDir, 120_000);
}

/** Compara refs locais (heads/tags) com o remoto via ls-remote; false se qualquer SHA divergir ou a consulta falhar (#182). */
export async function verifyPushedRefs(cloneDir: string, token?: string): Promise<boolean> {
  const localRes = await run(disableHooks(["git", "for-each-ref", "--format=%(objectname)%09%(refname)", "refs/heads", "refs/tags"]), { cwd: cloneDir, timeoutMs: 30_000, env: gitGuardEnv() });
  if (localRes.code !== 0) return false;
  const remoteRes = await run(disableHooks(["git", ...authConfigArgs(token), "ls-remote", "origin", "refs/heads/*", "refs/tags/*"]), { cwd: cloneDir, timeoutMs: 120_000, env: gitGuardEnv() });
  if (remoteRes.code !== 0) return false;
  const remoteRefs = new Map<string, string>();
  for (const line of remoteRes.stdout.split(/\r?\n/)) {
    const m = /^([0-9a-f]{40})\t(.+)$/.exec(line.trim());
    if (m && !m[2]!.endsWith("^{}")) remoteRefs.set(m[2]!, m[1]!);
  }
  for (const line of localRes.stdout.split(/\r?\n/)) {
    const [sha, ref] = line.split("\t");
    if (sha && ref && remoteRefs.get(ref) !== sha) return false;
  }
  return true;
}

export async function removeSecretFromHistory(repo: string, finding: Record<string, any>, cloneDir: string, log: Log, token?: string): Promise<boolean> {
  const file = finding.file ?? "";
  if (!file) { log(`Cannot remove secret: missing file path for ${repo}`, "ERROR"); return false; }
  if (simEnabled()) { log(`[SIMULATION] would rewrite history and force-push to remove ${repo}/${file}`, "INFO"); return false; }
  const remote = await getRemoteUrl(cloneDir);
  if (!remote) { log(`Cannot remove secret: no remote URL for ${repo}`, "ERROR"); return false; }
  try {
    await fetchAllBranchesLocally(cloneDir);
    // Backup antes de reescrever (#182): sem bundle, não há rollback.
    const backupDir = process.env.SECRET_REMOVER_BACKUP_DIR || join(tmpdir(), "secret-remover-backups");
    mkdirSync(backupDir, { recursive: true });
    const bundlePath = join(backupDir, `${repoSlug(repo)}-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}.bundle`);
    await git(["bundle", "create", bundlePath, "--all"], cloneDir, 120_000);
    log(`Backup bundle created before history rewrite: ${bundlePath}`);
    const r = await run(["git-filter-repo", "--path", file, "--invert-paths", "--force"], { cwd: cloneDir, timeoutMs: 300_000, env: gitGuardEnv() });
    if (r.timedOut) { log(`Timeout removing secret from ${repo}/${file}`, "ERROR"); return false; }
    if (r.code !== 0) { log(`git-filter-repo failed for ${repo}/${file}`, "ERROR"); return false; }
    if (process.env.SECRET_REMOVER_DRY_RUN === "true") {
      const count = await run(disableHooks(["git", "rev-list", "--count", "HEAD"]), { cwd: cloneDir, timeoutMs: 30_000, env: gitGuardEnv() });
      log(`SECRET_REMOVER_DRY_RUN: rewrite is local only for ${repo}/${file} (${count.stdout.trim()} commits); nothing pushed`, "WARNING");
      return false;
    }
    // filter-repo strips the remote; the stored URL is token-free so re-adding cannot embed a credential.
    await git(["remote", "add", "origin", remote], cloneDir, 10_000);
    await git([...authConfigArgs(token), "push", "--force", "--all"], cloneDir, 120_000);
    await git([...authConfigArgs(token), "push", "--force", "--tags"], cloneDir, 120_000);
    if (!(await verifyPushedRefs(cloneDir, token))) {
      log(`Post-push verification failed for ${repo}/${file}: remote refs do not match local refs`, "ERROR");
      return false;
    }
    log(`Secret removed from history: ${repo}/${file}. Rotacione a credencial exposta: a purga não revoga segredos já vazados.`);
    return true;
  } catch { log(`Error removing secret from ${repo}/${file}: git command failed`, "ERROR"); return false; }
}
