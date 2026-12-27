/**
 * Thin GitHub REST client (fetch, no SDK). Returns raw API JSON (snake_case), so `pr.head.sha`,
 * `pr.base.repo.full_name` etc. behave exactly like the PyGithub objects the Python agents used.
 */
import { GitHubRateBudgetExhausted, GitHubRateLimiter } from "./ratelimit.ts";
import { redactSecrets } from "../utils/secure-git.ts";
import { botLogin, liveBotToken } from "./bot-auth.ts";
import { acceptReviewSuggestions } from "./review-suggestions.ts";
import { performRequest, paginateWith } from "./client-request.ts";
import { getLogger } from "../utils/logger.ts";

const log = getLogger("github-client");
import { mergePrWith } from "./client-merge.ts";
import { attachPullMethods } from "./client-pulls.ts";
import { attachRepoMethods } from "./client-repos.ts";

const API = "https://api.github.com";
export class GithubError extends Error {
  constructor(public status: number, message: string, public data: any = null) { super(message); }
}
export type PR = Record<string, any>;
export type Result = [boolean, string];

// Encode each segment so '#', '?' and spaces in file names stay in the path; '/' separators are kept.
export const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

export class GithubClient {
  token: string;
  rateLimiter: GitHubRateLimiter | null;
  /** Requests that consumed quota (304 answers are free). */
  apiCalls = 0;
  private limitedUntil = 0;
  constructor(token?: string | null, rateLimiter?: GitHubRateLimiter | null, private baseUrl = API) {
    const t = token || process.env.GITHUB_TOKEN || process.env.GH_PAT;
    if (!t) throw new Error("GITHUB_TOKEN is required");
    this.token = t;
    this.rateLimiter = rateLimiter === undefined ? GitHubRateLimiter.fromEnv(t) : rateLimiter;
  }

  async request(method: string, path: string, body?: unknown, o: { raw?: boolean; accept?: string; retries?: number } = {}): Promise<any> {
    const wait = path.includes("/rate_limit") ? 0 : this.rateLimitedFor();
    // GitHub may ban clients that keep calling while limited: answer locally until the window resets.
    if (wait > 0) throw new GitHubRateBudgetExhausted(`GitHub rate limit exhausted; resets in ~${wait}s`, wait);
    try { return await performRequest({ token: this.token, baseUrl: this.baseUrl, rateLimiter: this.rateLimiter, onSpent: () => { this.apiCalls++; } }, method, path, body, o); }
    catch (e) {
      if (e instanceof GitHubRateBudgetExhausted && e.resource === "core") this.limitedUntil = Math.max(this.limitedUntil, Date.now() + e.retryAfterSeconds * 1000);
      throw e;
    }
  }
  /** Seconds until the quota resets, 0 when calls are allowed. Callers use it to notice a limit that inner code swallowed. */
  rateLimitedFor(): number { return Math.max(0, Math.ceil((this.limitedUntil - Date.now()) / 1000)); }
  get = (p: string) => this.request("GET", p);
  post = (p: string, b?: unknown) => this.request("POST", p, b ?? {});
  patch = (p: string, b: unknown) => this.request("PATCH", p, b);
  put = (p: string, b?: unknown) => this.request("PUT", p, b ?? {});
  delete = (p: string, b?: unknown) => this.request("DELETE", p, b);

  paginate<T = any>(path: string, o: { limit?: number; key?: string } = {}): Promise<T[]> {
    return paginateWith((m, p2, b, oo) => this.request(m, p2, b, oo), path, o);
  }

  // --- reads ----------------------------------------------------------------
  /** Issue search. Without `sort`, GitHub orders by best match; `limit` stops paging once enough items arrived. */
  searchPrs(query: string, o: { sort?: "updated" | "created"; order?: "asc" | "desc"; limit?: number } = {}): Promise<any[]> {
    const sort = o.sort ? `&sort=${o.sort}&order=${o.order ?? "desc"}` : "";
    return this.paginate(`/search/issues?q=${encodeURIComponent(query)}${sort}`, { key: "items", limit: o.limit });
  }
  getRepo(name: string) { return this.get(`/repos/${name}`); }
  getPull(repo: string, n: number): Promise<PR> { return this.get(`/repos/${repo}/pulls/${n}`); }
  /** Resolve a search-result issue to its PR. */
  getPrFromIssue(issue: any): Promise<PR> { return this.get(issue.pull_request?.url ?? `/repos/${issue.repository_url.replace(/.*repos\//, "")}/pulls/${issue.number}`); }
  /** App installation tokens cannot call /user/repos (403): list /installation/repositories first, fall back to /user/repos for PATs. */
  async getUserRepos(o: { sort?: string; direction?: string; limit?: number | null } = {}): Promise<any[]> {
    try {
      const all = await this.paginate<any>("/installation/repositories", { key: "repositories" });
      const field = o.sort === "created" ? "created_at" : o.sort === "pushed" ? "pushed_at" : "updated_at";
      const dir = o.direction === "asc" ? 1 : -1;
      all.sort((a, b) => dir * String(a[field] ?? "").localeCompare(String(b[field] ?? "")));
      const limit = o.limit === undefined ? 10 : o.limit;
      return limit ? all.slice(0, limit) : all;
    } catch (e) { if (!(e instanceof GithubError) || ![401, 403, 404].includes(e.status)) throw e; }
    return this.paginate(`/user/repos?sort=${o.sort ?? "updated"}&direction=${o.direction ?? "desc"}`, { limit: o.limit === undefined ? 10 : o.limit ?? undefined });
  }
  getIssueComments(repo: string, n: number) { return this.paginate(`/repos/${repo}/issues/${n}/comments`); }
  getReviewComments(repo: string, n: number) { return this.paginate(`/repos/${repo}/pulls/${n}/comments`); }
  getCommits(repo: string, n: number) { return this.paginate(`/repos/${repo}/pulls/${n}/commits`); }
  getFiles(repo: string, n: number) { return this.paginate(`/repos/${repo}/pulls/${n}/files`); }

  async getContents(repo: string, path: string, ref?: string): Promise<{ path: string; sha: string; content: string } | null> {
    try {
      const d = await this.get(`/repos/${repo}/contents/${encodePath(path)}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`);
      if (Array.isArray(d)) return null;
      if (d.encoding !== "base64" || (d.size > 0 && !d.content)) { // >1 MB: the contents API omits the body, read the blob instead
        const b = await this.get(`/repos/${repo}/git/blobs/${d.sha}`);
        return { path: d.path, sha: d.sha, content: Buffer.from(b.content ?? "", b.encoding === "base64" ? "base64" : "utf8").toString("utf8") };
      }
      return { path: d.path, sha: d.sha, content: Buffer.from(d.content ?? "", "base64").toString("utf8") };
    } catch (e) { if (e instanceof GithubError && e.status === 404) return null; throw e; }
  }
  async updateFile(repo: string, path: string, message: string, content: string, sha: string, branch: string) {
    return this.put(`/repos/${repo}/contents/${encodePath(path)}`, { message, content: Buffer.from(content, "utf8").toString("base64"), sha, branch });
  }

  // --- writes (same semantics as the Python client) -------------------------
  /** Update the PR branch against its base. Returns [ok, msg, headSha]. */
  async updatePrBranch(pr: PR, expectedHeadSha?: string): Promise<[boolean, string, string]> {
    try {
      await this.request("PUT", `/repos/${pr.base.repo.full_name}/pulls/${pr.number}/update-branch`, expectedHeadSha ? { expected_head_sha: expectedHeadSha } : {});
    } catch (e: any) {
      return [false, e instanceof GithubError ? `update-branch failed (${e.status}): ${e.message.slice(0, 200)}` : `update-branch request failed: ${e?.message ?? e}`, ""];
    }
    try { return [true, "Branch updated", (await this.getPull(pr.base.repo.full_name, pr.number)).head.sha]; }
    catch { return [true, "Branch updated (head SHA unknown)", ""]; }
  }

  mergePr(pr: PR, mergeMethod = "squash", expectedSha?: string, o?: { skipRefresh?: boolean }): Promise<Result> { return mergePrWith(this, pr, mergeMethod, expectedSha, o); }
  static isBaseBranchModifiedError(e: unknown): boolean {
    return e instanceof GithubError && e.status === 405 && `${e.message} ${e.data?.message ?? ""}`.toLowerCase().includes("base branch was modified");
  }

  /** Last line of defence: nothing bound for a public thread may carry a credential. */
  commentOnPr(pr: PR, body: string) { return this.post(`/repos/${pr.base.repo.full_name}/issues/${pr.number}/comments`, { body: redactSecrets(body) }); }

  private async attempt(fn: () => Promise<unknown>, ok: string): Promise<Result> {
    try { await fn(); return [true, ok]; } catch (e: any) { if (e instanceof GithubError) return [false, e.message]; throw e; }
  }
  addLabelToPr(pr: PR, label: string) { return this.attempt(() => this.post(`/repos/${pr.base.repo.full_name}/issues/${pr.number}/labels`, { labels: [label] }), `Label '${label}' added`); }
  addLabelsToPr(pr: PR, labels: string[]) { return this.attempt(() => this.post(`/repos/${pr.base.repo.full_name}/issues/${pr.number}/labels`, { labels }), `Labels added`); }
  addAssigneeToPr(pr: PR, login: string) { return this.attempt(() => this.post(`/repos/${pr.base.repo.full_name}/issues/${pr.number}/assignees`, { assignees: [login] }), `Assigned '${login}'`); }
  requestReviewerOnPr(pr: PR, login: string) { return this.attempt(() => this.post(`/repos/${pr.base.repo.full_name}/pulls/${pr.number}/requested_reviewers`, { reviewers: [login] }), `Requested reviewer '${login}'`); }
  closePr(pr: PR) { return this.attempt(() => this.patch(`/repos/${pr.base.repo.full_name}/pulls/${pr.number}`, { state: "closed" }), "PR closed successfully"); }

  // (Removido prHasNonBotCommits (#191): método morto, sem nenhum chamador, que
  // respondia `false` ("só bot") em erro da API — falha aberta se um dia fosse
  // usado numa decisão. Quem precisar disso deve tratar o erro explicitamente.)

  async commitFile(pr: PR, filePath: string, content: string, message: string): Promise<boolean> {
    try {
      const repo = pr.base.repo.full_name, f = await this.getContents(repo, filePath, pr.head.sha);
      if (!f) return false;
      await this.updateFile(repo, f.path, message, content, f.sha, pr.head.ref);
      return true;
    } catch (e) {
      if (e instanceof GithubError) {
        log.error(`Error committing file ${filePath}: ${e.status} ${e.message}`);
        return false;
      }
      throw e;
    }
  }

  acceptReviewSuggestions(pr: PR, botUsernames: string[]) { return acceptReviewSuggestions(this, pr, botUsernames); }
}

// --- extra helpers used by agents -------------------------------------------------

// --- extra helpers used by agents (declared here, implemented in client-pulls/client-repos) ---
attachPullMethods();
attachRepoMethods();

export interface GithubClient {
  createPull(repo: string, o: { title: string; body: string; head: string; base: string; draft?: boolean }): Promise<PR>;
  createIssue(repo: string, o: { title: string; body?: string; labels?: string[] }): Promise<PR>;
}
export interface GithubClient {
  getWorkflowRuns(repo: string, o?: { status?: string; branch?: string; workflow?: number; limit?: number }): Promise<any[]>;
  getWorkflows(repo: string): Promise<any[]>;
  getBranches(repo: string): Promise<any[]>;
  compare(repo: string, base: string, head: string): Promise<any>;
  deleteBranch(repo: string, branch: string): Promise<void>;
}
export interface GithubClient {
  getPulls(repo: string, o?: { state?: string; sort?: string; direction?: string }): Promise<PR[]>;
  createReview(pr: PR, o: { body: string; event?: string; comments?: any[]; commit_id?: string }): Promise<any>;
  getAuthenticatedLogin(): Promise<string>;
}
export interface GithubClient { getTreePaths(repo: string, ref: string): Promise<string[]>; }
GithubClient.prototype.getTreePaths = async function (repo, ref) {
  const d = await this.get(`/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  return (d.tree ?? []).map((i: any) => i.path);
};
export interface GithubClient {
  pathExists(repo: string, path: string): Promise<boolean>;
  getOpenIssues(repo: string, limit?: number): Promise<any[]>;
  getPathCommits(repo: string, path: string, limit?: number): Promise<any[]>;
}
export interface GithubClient {
  listContents(repo: string, path?: string): Promise<any[] | null>;
  getTree(repo: string, ref: string): Promise<any[]>;
}
export interface GithubClient { getReadme(repo: string): Promise<{ path: string; content: string } | null>; }
/** Repository README (any casing/extension); null when missing. */
export interface GithubClient {
  createUserRepo(o: { name: string; description: string; private?: boolean; autoInit?: boolean }): Promise<any>;
  getRef(repo: string, ref: string): Promise<any>;
  createRef(repo: string, ref: string, sha: string): Promise<any>;
  editRepo(repo: string, fields: Record<string, unknown>): Promise<any>;
}
export interface GithubClient {
  getCombinedStatus(repo: string, sha: string): Promise<{ statuses: any[] }>;
  getCheckRuns(repo: string, sha: string): Promise<any[]>;
  getLabels(repo: string): Promise<any[]>;
  createLabel(repo: string, o: { name: string; color: string; description?: string }): Promise<any>;
}
export interface GithubClient {
  createStatus(repo: string, sha: string, o: { state: string; context: string; description: string }): Promise<any>;
  removeLabel(pr: PR, label: string): Promise<void>;
  setDraft(pr: PR, draft: boolean): Promise<void>;
}
