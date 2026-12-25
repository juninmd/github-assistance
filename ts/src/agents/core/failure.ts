import type { GitHubRateBudgetExhausted } from "../../github/ratelimit.ts";

/** Work postponed by the GitHub quota: neither a success nor a failure. */
export const rateLimitedResult = (e: Pick<GitHubRateBudgetExhausted, "retryAfterSeconds">) => ({ status: "rate_limited", retry_after_seconds: e.retryAfterSeconds });
export const isRateLimitedResult = (r?: Record<string, any> | null): boolean => r?.status === "rate_limited";

/** Single failure predicate shared by batch orchestration and reporting, so both agree on what failed. */
export const isFailureResult = (r: Record<string, any>): boolean => !!r.error || ["failed", "blocked"].includes(r.status);
