/** Repo/content/status helpers attached to GithubClient.prototype (declarations live in client.ts). */
import { GithubClient, GithubError, encodePath } from "./client.ts";

export function attachRepoMethods(): void {
GithubClient.prototype.getWorkflowRuns = async function (repo, o = {}) {
  const q = new URLSearchParams({ ...(o.status ? { status: o.status } : {}), ...(o.branch ? { branch: o.branch } : {}) }).toString();
  return this.paginate(`/repos/${repo}/actions/${o.workflow ? `workflows/${o.workflow}/` : ""}runs${q ? `?${q}` : ""}`, { limit: o.limit ?? 30, key: "workflow_runs" });
};
GithubClient.prototype.getWorkflows = function (repo) { return this.paginate(`/repos/${repo}/actions/workflows`, { key: "workflows" }); };
GithubClient.prototype.getBranches = function (repo) { return this.paginate(`/repos/${repo}/branches`); };
GithubClient.prototype.compare = function (repo, base, head) { return this.get(`/repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`); };
GithubClient.prototype.deleteBranch = async function (repo, branch) { await this.delete(`/repos/${repo}/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`); };
GithubClient.prototype.getTreePaths = async function (repo, ref) {
  const d = await this.get(`/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  return (d.tree ?? []).map((i: any) => i.path);
};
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
/** Repository README (any casing/extension); null when missing. */
GithubClient.prototype.getReadme = async function (repo) {
  try { const d = await this.get(`/repos/${repo}/readme`); return { path: d.path, content: Buffer.from(d.content ?? "", "base64").toString("utf8") }; }
  catch (e) { if (e instanceof GithubError && e.status === 404) return null; throw e; }
};
GithubClient.prototype.createUserRepo = function (o) { return this.post("/user/repos", { name: o.name, description: o.description, private: o.private ?? true, auto_init: o.autoInit ?? true }); };
GithubClient.prototype.getRef = function (repo, ref) { return this.get(`/repos/${repo}/git/ref/${ref}`); };
GithubClient.prototype.createRef = function (repo, ref, sha) { return this.post(`/repos/${repo}/git/refs`, { ref, sha }); };
GithubClient.prototype.editRepo = function (repo, fields) { return this.patch(`/repos/${repo}`, fields); };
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
GithubClient.prototype.createStatus = function (repo, sha, o) { return this.post(`/repos/${repo}/statuses/${sha}`, o); };
}
