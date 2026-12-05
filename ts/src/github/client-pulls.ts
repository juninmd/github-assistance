/** Pull/issue/review helpers attached to GithubClient.prototype (declarations live in client.ts). */
import { GithubClient, GithubError, encodePath } from "./client.ts";
import { botLogin } from "./bot-auth.ts";

export function attachPullMethods(): void {
GithubClient.prototype.createPull = function (repo, o) { return this.post(`/repos/${repo}/pulls`, o); };
GithubClient.prototype.createIssue = function (repo, o) { return this.post(`/repos/${repo}/issues`, o); };
GithubClient.prototype.getPulls = function (repo, o = {}) {
  return this.paginate(`/repos/${repo}/pulls?state=${o.state ?? "open"}&sort=${o.sort ?? "updated"}&direction=${o.direction ?? "desc"}`);
};
GithubClient.prototype.createReview = function (pr, o) {
  return this.post(`/repos/${pr.base.repo.full_name}/pulls/${pr.number}/reviews`, { body: o.body, event: o.event ?? "COMMENT", comments: o.comments ?? [], ...(o.commit_id ? { commit_id: o.commit_id } : {}) });
};
GithubClient.prototype.getAuthenticatedLogin = async function () { return (await botLogin()) ?? (await this.get("/user")).login; };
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
}
