/**
 * Thin GitHub REST client (fetch, no SDK). Returns raw API JSON (snake_case), so `pr.head.sha`,
 * `pr.base.repo.full_name` etc. behave exactly like the PyGithub objects the Python agents used.
 */
import { GitHubRateLimiter } from "./ratelimit.ts";
import { redactSecrets } from "../utils/secure-git.ts";
import { botLogin, liveBotToken } from "./bot-auth.ts";
import { acceptReviewSuggestions } from "./review-suggestions.ts";

const API = "https://api.github.com";
export class GithubError extends Error {
  constructor(public status: number, message: string, public data: any = null) { super(message); }
}
export type PR = Record<string, any>;
export type Result = [boolean, string];

// Encode each segment so '#', '?' and spaces in file names stay in the path; '/' separators are kept.
const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

export class GithubClient {
  token: string;
  rateLimiter: GitHubRateLimiter | null;
  constructor(token?: string | null, rateLimiter?: GitHubRateLimiter | null, private baseUrl = API) {
    const t = token || process.env.GITHUB_TOKEN || process.env.GH_PAT;
    if (!t) throw new Error("GITHUB_TOKEN is required");
    this.token = t;
    this.rateLimiter = rateLimiter === undefined ? GitHubRateLimiter.fromEnv(t) : rateLimiter;
  }

  async request(method: string, path: string, body?: unknown, o: { raw?: boolean; accept?: string; retries?: number } = {}): Promise<any> {
    const url = path.startsWith("http") ? path : this.baseUrl + path;
    const idempotent = ["GET", "HEAD", "PUT", "DELETE"].includes(method.toUpperCase());
    for (let attempt = 0; ; attempt++) {
      await this.rateLimiter?.acquire(url);
      let res: Response;
      try {
        res = await fetch(url, {
          method, signal: AbortSignal.timeout(300_000),
          headers: { Authorization: `token ${liveBotToken() ?? this.token}`, Accept: o.accept ?? "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch (e) { if (idempotent && attempt < (o.retries ?? 3)) { await Bun.sleep(1000 * 2 ** attempt); continue; } throw e; }
      await this.rateLimiter?.observe(res.headers);
      // A POST may already have been applied when a 5xx comes back: only idempotent methods retry on it.
      if (idempotent && [500, 502, 503].includes(res.status) && attempt < (o.retries ?? 3)) { await Bun.sleep(1000 * 2 ** attempt); continue; }
      const retryAfter = Number(res.headers.get("retry-after"));
      if ((res.status === 429 || (res.status === 403 && retryAfter > 0)) && attempt < (o.retries ?? 3)) {
        await Bun.sleep(Math.min(Math.max(retryAfter || 2 ** attempt, 1), 60) * 1000 + Math.floor(Math.random() * 1000)); continue;
      }
      if (!res.ok) {
        const text = await res.text();
        let data: any = null;
        try { data = JSON.parse(text); } catch { /* plain */ }
        throw new GithubError(res.status, `${res.status} ${data?.message ?? text.slice(0, 200)}`, data);
      }
      if (o.raw) return res;
      if (res.status === 204) return null;
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    }
  }
  get = (p: string) => this.request("GET", p);
  post = (p: string, b?: unknown) => this.request("POST", p, b ?? {});
  patch = (p: string, b: unknown) => this.request("PATCH", p, b);
  put = (p: string, b?: unknown) => this.request("PUT", p, b ?? {});
  delete = (p: string, b?: unknown) => this.request("DELETE", p, b);

  /** Follow Link rel=next up to `limit` items. `key` unwraps envelope objects (e.g. search items). */
  async paginate<T = any>(path: string, o: { limit?: number; key?: string } = {}): Promise<T[]> {
    const out: T[] = [];
    let next: string | null = path + (path.includes("?") ? "&" : "?") + "per_page=100";
    while (next && out.length < (o.limit ?? Infinity)) {
      const res: Response = await this.request("GET", next, undefined, { raw: true });
      const data = await res.json();
      out.push(...((o.key ? data[o.key] : data) ?? []));
      next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "")?.[1] ?? null;
    }
    return o.limit ? out.slice(0, o.limit) : out;
  }

  // --- reads ----------------------------------------------------------------
  searchPrs(query: string): Promise<any[]> { return this.paginate(`/search/issues?q=${encodeURIComponent(query)}`, { key: "items" }); }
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
    return this.put(`/repos/${repo}/contents/${path}`, { message, content: Buffer.from(content, "utf8").toString("base64"), sha, branch });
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

  /** Merge only if the head SHA still matches the SHA validated earlier. */
  async mergePr(pr: PR, mergeMethod = "squash", expectedSha?: string): Promise<Result> {
    const repo = pr.base.repo.full_name;
    let current: PR;
    try { current = await this.getPull(repo, pr.number); } catch (e: any) { return [false, `could not re-fetch PR before merge: ${e?.message ?? e}`]; }
    if (expectedSha && current.head.sha !== expectedSha)
      return [false, `HEAD changed since validation (expected ${expectedSha.slice(0, 8)}, got ${current.head.sha.slice(0, 8)}); re-validate before merging`];
    const body = { merge_method: mergeMethod, ...(expectedSha ? { sha: expectedSha } : {}) };
    try { await this.put(`/repos/${repo}/pulls/${pr.number}/merge`, body); return [true, "Merged successfully"]; }
    catch (e: any) {
      if (!GithubClient.isBaseBranchModifiedError(e)) return [false, String(e?.message ?? e)];
    }
    try {
      const fresh = await this.getPull(repo, pr.number);
      if (expectedSha && fresh.head.sha !== expectedSha) return [false, "HEAD changed after base update; re-validate before merging"];
      await this.put(`/repos/${repo}/pulls/${pr.number}/merge`, body);
      return [true, "Merged successfully after refreshing PR base"];
    } catch (e: any) { return [false, String(e?.message ?? e)]; }
  }
  static isBaseBranchModifiedError(e: unknown): boolean {
    return e instanceof GithubError && e.status === 405 && `${e.message} ${e.data?.message ?? ""}`.toLowerCase().includes("base branch was modified");
  }

  /** Last line of defence: nothing bound for a public thread may carry a credential. */
  commentOnPr(pr: PR, body: string) { return this.post(`/repos/${pr.base.repo.full_name}/issues/${pr.number}/comments`, { body: redactSecrets(body) }); }

  private async attempt(fn: () => Promise<unknown>, ok: string): Promise<Result> {
    try { await fn(); return [true, ok]; } catch (e: any) { if (e instanceof GithubError) return [false, e.message]; throw e; }
  }
  addLabelToPr(pr: PR, label: string) { return this.attempt(() => this.post(`/repos/${pr.base.repo.full_name}/issues/${pr.number}/labels`, { labels: [label] }), `Label '${label}' added`); }
  addAssigneeToPr(pr: PR, login: string) { return this.attempt(() => this.post(`/repos/${pr.base.repo.full_name}/issues/${pr.number}/assignees`, { assignees: [login] }), `Assigned '${login}'`); }
  requestReviewerOnPr(pr: PR, login: string) { return this.attempt(() => this.post(`/repos/${pr.base.repo.full_name}/pulls/${pr.number}/requested_reviewers`, { reviewers: [login] }), `Requested reviewer '${login}'`); }
  closePr(pr: PR) { return this.attempt(() => this.patch(`/repos/${pr.base.repo.full_name}/pulls/${pr.number}`, { state: "closed" }), "PR closed successfully"); }

  async prHasNonBotCommits(pr: PR, botLogin = "dependabot[bot]"): Promise<boolean> {
    try {
      const norm = (s: string) => s.trim().toLowerCase().replace(/\[bot\]$/, "");
      for (const c of await this.getCommits(pr.base.repo.full_name, pr.number)) {
        const a = c.author?.login;
        if (a && ![botLogin.toLowerCase(), norm(botLogin)].includes(a.toLowerCase())) return true;
      }
      return false;
    } catch (e) { if (e instanceof GithubError) return false; throw e; }
  }

  async commitFile(pr: PR, filePath: string, content: string, message: string): Promise<boolean> {
    try {
      const repo = pr.base.repo.full_name, f = await this.getContents(repo, filePath, pr.head.sha);
      if (!f) return false;
      await this.updateFile(repo, f.path, message, content, f.sha, pr.head.ref);
      return true;
    } catch (e) { if (e instanceof GithubError) return false; throw e; }
  }

  acceptReviewSuggestions(pr: PR, botUsernames: string[]) { return acceptReviewSuggestions(this, pr, botUsernames); }
}

// --- extra helpers used by agents -------------------------------------------------
export interface GithubClient {
  createPull(repo: string, o: { title: string; body: string; head: string; base: string; draft?: boolean }): Promise<PR>;
  createIssue(repo: string, o: { title: string; body?: string; labels?: string[] }): Promise<PR>;
}
GithubClient.prototype.createPull = function (repo, o) { return this.post(`/repos/${repo}/pulls`, o); };
GithubClient.prototype.createIssue = function (repo, o) { return this.post(`/repos/${repo}/issues`, o); };

export interface GithubClient {
  getWorkflowRuns(repo: string, o?: { status?: string; limit?: number }): Promise<any[]>;
  getBranches(repo: string): Promise<any[]>;
  compare(repo: string, base: string, head: string): Promise<any>;
  deleteBranch(repo: string, branch: string): Promise<void>;
}
GithubClient.prototype.getWorkflowRuns = async function (repo, o = {}) {
  return this.paginate(`/repos/${repo}/actions/runs${o.status ? `?status=${o.status}` : ""}`, { limit: o.limit ?? 30, key: "workflow_runs" });
};
GithubClient.prototype.getBranches = function (repo) { return this.paginate(`/repos/${repo}/branches`); };
GithubClient.prototype.compare = function (repo, base, head) { return this.get(`/repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`); };
GithubClient.prototype.deleteBranch = async function (repo, branch) { await this.delete(`/repos/${repo}/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`); };

export interface GithubClient {
  getPulls(repo: string, o?: { state?: string; sort?: string; direction?: string }): Promise<PR[]>;
  createReview(pr: PR, o: { body: string; event?: string; comments?: any[]; commit_id?: string }): Promise<any>;
  getAuthenticatedLogin(): Promise<string>;
}
GithubClient.prototype.getPulls = function (repo, o = {}) {
  return this.paginate(`/repos/${repo}/pulls?state=${o.state ?? "open"}&sort=${o.sort ?? "updated"}&direction=${o.direction ?? "desc"}`);
};
GithubClient.prototype.createReview = function (pr, o) {
  return this.post(`/repos/${pr.base.repo.full_name}/pulls/${pr.number}/reviews`, { body: o.body, event: o.event ?? "COMMENT", comments: o.comments ?? [], ...(o.commit_id ? { commit_id: o.commit_id } : {}) });
};
GithubClient.prototype.getAuthenticatedLogin = async function () { return (await botLogin()) ?? (await this.get("/user")).login; };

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
/** True for a file or directory; false on 404 (other errors propagate). */
GithubClient.prototype.pathExists = async function (repo, path) {
  try { await this.get(`/repos/${repo}/contents/${encodePath(path)}`); return true; } catch (e) { if (e instanceof GithubError && e.status === 404) return false; throw e; }
};
/** Open issues excluding pull requests (the REST issues endpoint mixes them). */
GithubClient.prototype.getOpenIssues = async function (repo, limit = 50) {
  const out: any[] = [];
  let next: string | null = `/repos/${repo}/issues?state=open&per_page=100`;
  while (next && out.length < limit) { // PRs share this endpoint: filter per page, then apply the limit
    const res: Response = await this.request("GET", next, undefined, { raw: true });
    out.push(...((await res.json()) as any[]).filter((i) => !i.pull_request));
    next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "")?.[1] ?? null;
  }
  return out.slice(0, limit);
};
GithubClient.prototype.getPathCommits = function (repo, path, limit = 1) { return this.paginate(`/repos/${repo}/commits?path=${encodeURIComponent(path)}`, { limit }); };

export interface GithubClient {
  listContents(repo: string, path?: string): Promise<any[] | null>;
  getTree(repo: string, ref: string): Promise<any[]>;
}
/** Directory listing (`path` "" = repo root); null when missing or the path is a file. */
GithubClient.prototype.listContents = async function (repo, path = "") {
  try { const d = await this.get(`/repos/${repo}/contents/${encodePath(path)}`); return Array.isArray(d) ? d : null; }
  catch (e) { if (e instanceof GithubError && e.status === 404) return null; throw e; }
};
/** Recursive git tree entries ({path, type, size}). */
GithubClient.prototype.getTree = async function (repo, ref) {
  const d = await this.get(`/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  const tree: any[] & { truncated?: boolean } = d.tree ?? [];
  if (d.truncated) tree.truncated = true;
  return tree;
};

export interface GithubClient { getReadme(repo: string): Promise<{ path: string; content: string } | null>; }
/** Repository README (any casing/extension); null when missing. */
GithubClient.prototype.getReadme = async function (repo) {
  try { const d = await this.get(`/repos/${repo}/readme`); return { path: d.path, content: Buffer.from(d.content ?? "", "base64").toString("utf8") }; }
  catch (e) { if (e instanceof GithubError && e.status === 404) return null; throw e; }
};

export interface GithubClient {
  createUserRepo(o: { name: string; description: string; private?: boolean; autoInit?: boolean }): Promise<any>;
  getRef(repo: string, ref: string): Promise<any>;
  createRef(repo: string, ref: string, sha: string): Promise<any>;
  editRepo(repo: string, fields: Record<string, unknown>): Promise<any>;
}
GithubClient.prototype.createUserRepo = function (o) { return this.post("/user/repos", { name: o.name, description: o.description, private: o.private ?? true, auto_init: o.autoInit ?? true }); };
GithubClient.prototype.getRef = function (repo, ref) { return this.get(`/repos/${repo}/git/ref/${ref}`); };
GithubClient.prototype.createRef = function (repo, ref, sha) { return this.post(`/repos/${repo}/git/refs`, { ref, sha }); };
GithubClient.prototype.editRepo = function (repo, fields) { return this.patch(`/repos/${repo}`, fields); };

export interface GithubClient {
  getCombinedStatus(repo: string, sha: string): Promise<{ statuses: any[] }>;
  getCheckRuns(repo: string, sha: string): Promise<any[]>;
  getLabels(repo: string): Promise<any[]>;
  createLabel(repo: string, o: { name: string; color: string; description?: string }): Promise<any>;
}
GithubClient.prototype.getCombinedStatus = async function (repo, sha) {
  // The combined-status endpoint pages its statuses; a failure beyond page 1 must not be hidden.
  const first = await this.get(`/repos/${repo}/commits/${sha}/status?per_page=100&page=1`);
  const total = Number(first.total_count ?? 0);
  for (let page = 2; (first.statuses?.length ?? 0) < total && page <= 10; page++) {
    const more = await this.get(`/repos/${repo}/commits/${sha}/status?per_page=100&page=${page}`);
    if (!more.statuses?.length) break;
    first.statuses.push(...more.statuses);
  }
  return first;
};
GithubClient.prototype.getCheckRuns = function (repo, sha) { return this.paginate(`/repos/${repo}/commits/${sha}/check-runs`, { key: "check_runs" }); };
GithubClient.prototype.getLabels = function (repo) { return this.paginate(`/repos/${repo}/labels`); };
GithubClient.prototype.createLabel = function (repo, o) { return this.post(`/repos/${repo}/labels`, o); };

export interface GithubClient {
  createStatus(repo: string, sha: string, o: { state: string; context: string; description: string }): Promise<any>;
  removeLabel(pr: PR, label: string): Promise<void>;
  setDraft(pr: PR, draft: boolean): Promise<void>;
}
GithubClient.prototype.createStatus = function (repo, sha, o) { return this.post(`/repos/${repo}/statuses/${sha}`, o); };
GithubClient.prototype.removeLabel = async function (pr, label) {
  try { await this.delete(`/repos/${pr.base.repo.full_name}/issues/${pr.number}/labels/${encodeURIComponent(label)}`); }
  catch (e) { if (!(e instanceof GithubError && e.status === 404)) throw e; }
};
/** Draft toggle needs GraphQL (REST cannot convert a PR to draft). */
GithubClient.prototype.setDraft = async function (pr, draft) {
  const mutation = draft ? "convertPullRequestToDraft" : "markPullRequestReadyForReview";
  const res = await this.request("POST", "https://api.github.com/graphql", { query: `mutation($id:ID!){${mutation}(input:{pullRequestId:$id}){clientMutationId}}`, variables: { id: pr.node_id } });
  if (res?.errors?.length) throw new Error(String(res.errors[0].message));
};
