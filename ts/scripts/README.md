# Scripts

Utility scripts for development and maintenance, run from the repository root or `ts/`.

## Quality gates

- `bun run typecheck` (run from `ts/`): TypeScript strict checking via `tsc --noEmit`.
- `bun test` (run from `ts/`): Bun test suite.
- `bun ts/scripts/check-no-cron.ts --repo-dir .`: rejects scheduled GitHub Actions workflows.

## `benchmark.ts`

Micro-benchmarks for the durable queue, the webhook API and cold start.
`--out file.json` measures the current checkout; `--compare base.json head.json`
prints a markdown table. Method and latest results: [docs/BENCHMARK.md](../../docs/BENCHMARK.md).

## `seed-demo-queue.ts`

Creates a throwaway SQLite queue with deterministic demo data to explore the
dashboard locally (`--db /tmp/demo/webhooks.db`). Refuses to run on a database
that already has jobs.

## Other scripts

- `review-dry-run.ts` — inspect review decisions without writing externally.
- `dependency-dry-run.ts` — detect dependency ecosystems without creating PRs.
- `readme-score.ts` — score README files against the rubric.
- `fetch-top-repos.ts`, `repo-listing.ts` — portfolio discovery helpers.
- `generate-missing-docs.ts`, `missing-docs.ts` — documentation gap reports.
