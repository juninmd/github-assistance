/** Stateful in-memory GitHub fake for overhaul regression tests and the benchmark harness. */
export type LabelMutation = { pr: number; action: "add" | "remove"; label: string };

export function fakePr(o: Record<string, any> = {}): Record<string, any> {
  const repo = o.repo ?? "juninmd/demo";
  const sha = o.sha ?? "a".repeat(40);
  return {
    number: 1, title: "PR", html_url: `https://github.com/${repo}/pull/1`, state: "open", draft: false,
    mergeable: true, mergeable_state: "clean", created_at: "2020-01-01T00:00:00Z", updated_at: new Date(Date.now() - 600_000).toISOString(),
    labels: [], assignees: [{ login: "juninmd" }], requested_reviewers: [{ login: "juninmd" }],
    user: { login: "juninmd" }, additions: 1, deletions: 1,
    head: { sha, ref: "feature", repo: { full_name: repo } }, base: { ref: "main", sha: "b".repeat(40), repo: { full_name: repo } },
    ...o,
  };
}

export function makeFakeGithub(prs: Record<string, any>[], opts: {
  checkRuns?: (sha: string) => any[];
  statuses?: (sha: string) => any[];
  files?: any[];
  latencyMs?: number;
  comments?: Record<number, any[]>;
  pathExists?: (repo: string, path: string) => boolean;
} = {}) {
  const calls: string[] = [];
  const apiCounts = new Map<string, number>();
  const labelEvents: LabelMutation[] = [];
  const mergeCalls: { number: number; method: string; sha: string }[] = [];
  const repoLabels = new Map<string, Set<string>>();
  const comments = new Map<number, any[]>();
  for (const [n, list] of Object.entries(opts.comments ?? {})) comments.set(Number(n), [...list]);
  for (const p of prs) if (!comments.has(p.number)) comments.set(p.number, []);
  const byNumber = new Map(prs.map((p) => [p.number, p]));
  const after = async (name: string, fn: () => any) => {
    calls.push(name);
    apiCounts.set(name, (apiCounts.get(name) ?? 0) + 1);
    if (opts.latencyMs) await Bun.sleep(opts.latencyMs);
    return fn();
  };
  const gh: any = {
    calls, apiCounts, labelEvents, mergeCalls, comments, labelNames: repoLabels,
    getPull: (repo: string, n: number) => after("getPull", () => { const p = byNumber.get(n); if (!p) throw new Error("404"); return p; }),
    searchPrs: () => after("searchPrs", () => prs.map((p) => ({ number: p.number, repository_url: `https://api.github.com/repos/${p.base.repo.full_name}`, pull_request: { url: `/repos/${p.base.repo.full_name}/pulls/${p.number}` } }))),
    getPrFromIssue: (issue: any) => after("getPrFromIssue", () => { const n = Number(String(issue.pull_request?.url ?? issue.number ?? "").split("/").pop()); return byNumber.get(n); }),
    getIssueComments: (_repo: string, n: number) => after("getIssueComments", () => comments.get(n) ?? []),
    commentOnPr: (pr: any, body: string) => after("commentOnPr", () => {
      const list = comments.get(pr.number) ?? [];
      list.push({ user: { login: "juninmd-bot[bot]" }, body, created_at: new Date().toISOString() });
      comments.set(pr.number, list);
      return {};
    }),
    getReviewComments: () => after("getReviewComments", () => []),
    getCombinedStatus: (_repo: string, sha: string) => after("getCombinedStatus", () => ({ statuses: opts.statuses?.(sha) ?? [] })),
    getCheckRuns: (_repo: string, sha: string) => after("getCheckRuns", () => opts.checkRuns?.(sha) ?? [{ name: "ci", status: "completed", conclusion: "success" }]),
    getLabels: (repo: string) => after("getLabels", () => [...(repoLabels.get(repo) ?? [])].map((name) => ({ name }))),
    createLabel: (repo: string, o: { name: string }) => after("createLabel", () => { const s = repoLabels.get(repo) ?? new Set(); s.add(o.name); repoLabels.set(repo, s); return {}; }),
    addLabelToPr: (pr: any, label: string) => after("addLabelToPr", () => {
      labelEvents.push({ pr: pr.number, action: "add", label });
      if (!pr.labels.some((l: any) => (l.name ?? l).toLowerCase() === label.toLowerCase())) pr.labels.push({ name: label });
      return [true, "ok"];
    }),
    addLabelsToPr: (pr: any, labels: string[]) => after("addLabelsToPr", () => {
      for (const label of labels) {
        labelEvents.push({ pr: pr.number, action: "add", label });
        if (!pr.labels.some((l: any) => (l.name ?? l).toLowerCase() === label.toLowerCase())) pr.labels.push({ name: label });
      }
      return [true, "ok"];
    }),
    removeLabel: (pr: any, label: string) => after("removeLabel", () => {
      labelEvents.push({ pr: pr.number, action: "remove", label });
      pr.labels = pr.labels.filter((l: any) => (l.name ?? l).toLowerCase() !== label.toLowerCase());
    }),
    createStatus: (repo: string, sha: string, o: any) => after("createStatus", () => ({ repo, sha, ...o })),
    setDraft: (pr: any, draft: boolean) => after("setDraft", () => { pr.draft = draft; return {}; }),
    pathExists: (repo: string, path: string) => after("pathExists", () => opts.pathExists ? opts.pathExists(repo, path) : true),
    getFiles: (_repo: string, _n: number) => after("getFiles", () => opts.files ?? [{ filename: "a.txt", status: "modified", patch: "@@ -1 +1 @@\n-old\n+new" }]),
    getContents: () => after("getContents", () => null),
    getCommits: () => after("getCommits", () => [{ sha: "a".repeat(40), commit: { committer: { date: "2020-01-01T00:00:00Z" } } }]),
    compare: () => after("compare", () => ({ behind_by: 0 })),
    acceptReviewSuggestions: () => after("acceptReviewSuggestions", () => [true, "No suggestions found to apply", 0]),
    addAssigneeToPr: () => after("addAssigneeToPr", () => [true, "ok"]),
    requestReviewerOnPr: () => after("requestReviewerOnPr", () => [true, "ok"]),
    updatePrBranch: () => after("updatePrBranch", () => [false, "not behind", ""]),
    mergePr: (pr: any, method = "squash", sha = "") => after("mergePr", () => {
      mergeCalls.push({ number: pr.number, method, sha });
      if (pr.merged) return [false, "405 Pull Request is not mergeable"];
      pr.merged = true; pr.merged_at = new Date().toISOString();
      return [true, "Merged successfully"];
    }),
    paginate: () => after("paginate", () => []),
  };
  return gh;
}
