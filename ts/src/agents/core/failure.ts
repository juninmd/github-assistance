/** Single failure predicate shared by batch orchestration and reporting, so both agree on what failed. */
export const isFailureResult = (r: Record<string, any>): boolean => !!r.error || ["failed", "blocked"].includes(r.status);
