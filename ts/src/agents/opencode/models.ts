/** One model for every opencode task: `litellm/cloud/auto` on the cluster LiteLLM gateway; env vars override it. */
export const DEFAULT_CLOUD_MODEL = "litellm/cloud/auto";
/** Agent tasks (local and runner). */
export const taskModel = () => process.env.OPENCODE_MODEL || DEFAULT_CLOUD_MODEL;
/** PR review, its verifier and the pipeline fixer. */
export const reviewModel = () => process.env.OPENCODE_REVIEW_MODEL || DEFAULT_CLOUD_MODEL;
/** The gateway routes each call, so a failed or unfinished answer earns a second attempt; the PR deadline still bounds both. */
export const reviewAttempts = () => [reviewModel(), reviewModel()];
