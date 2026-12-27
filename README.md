# Github Assistance

[![Validate](https://github.com/juninmd/github-assistance/actions/workflows/validate.yml/badge.svg)](https://github.com/juninmd/github-assistance/actions/workflows/validate.yml)
[![codecov](https://codecov.io/gh/juninmd/github-assistance/branch/master/graph/badge.svg)](https://codecov.io/gh/juninmd/github-assistance)
[![Gitleaks](https://img.shields.io/badge/secret_scanning-gitleaks-blue.svg)](https://github.com/juninmd/github-assistance/actions/workflows/security.yml)
[![Bun](https://img.shields.io/badge/runtime-bun-black.svg)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/lang-typescript-blue.svg)](https://www.typescriptlang.org)

A fleet of eight AI agents that keeps a GitHub portfolio on autopilot. It
reviews and squash-merges pull requests, watches CI, updates dependencies,
enforces repository standards, cleans merged branches, scans for leaked secrets
— and hands larger coding work to [opencode](https://opencode.ai).

Built with Bun + TypeScript, with a durable SQLite job queue, a non-bypassable
merge policy and Telegram notifications. Runs in Kubernetes.

- **One identity, one place to look.** Every agent acts as the `juninmd-bot`
  GitHub App, and the agents that touch the portfolio report to Telegram. Agent
  output (PRs, issues, chat) is in Brazilian Portuguese.
- **Autonomy is explicit.** `AUTOMATION_MODE` plus the per-repo autonomy policy
  set the ceiling (`observe`, `suggest`, `fix`, `merge`), and `SIMULATION_MODE`
  dry-runs every write.
- **Everything is a decision you can audit.** Merges explain themselves through
  a CLI and an API endpoint.

Agent personas and the interaction protocol live in [AGENTS.md](AGENTS.md); the
queue, merge policy and operational limits are in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Agents

Eight agents with one scope each are declared in a single table,
`ts/src/agents/catalog.ts`, and run through one CLI. Composite agents run older
agents as internal **stages** — a stage toggle disables only that stage.

| Agent | What it does | Stages | Autonomy |
|---|---|---|---|
| `secret-guard` | Gitleaks across the portfolio plus the no-cron policy. A real secret leaves git history **only after the owner approves** (Telegram button or `/aprovar` on the approval issue) | `scan`, `remove` | suggest |
| `pr-assistant` | Owns every PR: AGENTS.md gate, review on a clone of the real branch diff, SAST, conflict flagging, check waiting and squash merge through the safe-merge policy | — | merge |
| `flow-watch` | Reports failing pipelines and stalled PRs on Telegram. Opens nothing | `ci`, `sla` | observe |
| `dependency-manager` | CVEs first, then patch/minor updates, in one grouped and tested PR | — | fix |
| `repo-standards` | `AGENTS.md` and `.agents/` in every active repo (missing AGENTS.md first, capped per run, one open PR per repo) plus README upkeep | `agents-md`, `readme` | fix |
| `branch-cleaner` | Deletes branches already merged into the default branch — never the default branch, never one with an open PR | — | fix |
| `builder` | Plans and implements code and UI changes via opencode. PRs are **draft + `keep-draft`**: reviewed by the bot, never marked ready or merged by it | `plan`, `code`, `ui` | fix, no merge |
| `project-creator` | Scaffolds a new project from a portfolio-grounded idea (opt-in, weekly) | — | suggest |

Former agent names still work from the CLI and run only their stage, so existing
CronJobs keep their behavior: `security-scanner`, `secret-remover`, `ci-health`,
`pr-sla`, `intelligence-standardizer`, `readme-curator`, `product-manager`,
`senior-developer`, `interface-developer`. `code-reviewer` and
`conflict-resolver` are retired — their work now runs inside `pr-assistant`, so
those names exit as a no-op instead of starting a second PR pass.

Every opencode run uses the owner's contract: the global `AGENTS.md` plus skills
from [juninmd/skills](https://github.com/juninmd/skills), refreshed at runtime at
most hourly with the image copy as fallback (the commit appears in PR bodies and
review footers), and the `litellm/cloud/auto` model for every task.

## Quick start

Requires [Bun](https://bun.sh) 1.4+ (CI pins 1.4.4; `package.json` requires
`>= 1.2`). Node.js is needed only on a host that runs `build_check` against
`npm`-based repositories.

Run the CLI from the repository root so Bun loads `.env` from there and the default
config paths (`config/repositories.json`, `config/priorities.json`) resolve:

```bash
bun install --cwd ts
cp .env.example .env            # fill in GITHUB_TOKEN, AI keys, Telegram...

bun ts/src/cli/run-agent.ts pr-assistant                     # one agent
bun ts/src/cli/run-agent.ts pr-assistant --pr owner/repo#42  # a single PR
bun ts/src/cli/run-agent.ts repo-standards --ai-provider gemini --ai-model gemini-2.5-flash
bun ts/src/cli/run-agent.ts all                              # all enabled agents, in dependency order
```

Results are written to `results/*.json` at the repository root (override with `RESULTS_DIR`) and
summarized on Telegram. `run-agent all` exits non-zero if any agent fails; a PR
blocked by pending CI or by `observe` mode is not counted as a failure.

## Dashboard

The webhook server ships a control room at `/dashboard/`: queue health, outcome
charts, a searchable job table with a detail drawer (reprocess a job, explain why
a PR was not merged), an open-PR board that groups PRs by situation and explains
each one on demand, a Repositórios tab with per-repository health, a Decisões
audit of merge/waiver/billing decisions, a per-agent LLM cost view (needs
`AI_USAGE_LOG`) and the agent fleet. It is plain HTML, CSS and ES modules — no
build step, no CDN, strict CSP — and reads `/api/*` with `ADMIN_API_TOKEN`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dashboard/overview-dark.png">
  <img alt="Overview tab with queue totals, jobs per hour, merge decisions and the busiest repositories" src="docs/assets/dashboard/overview-light.png">
</picture>

| Queue, with the detail drawer | Agent fleet | Phone |
|---|---|---|
| <img alt="Job table with one PR open in the drawer: state, attempts, lease and payload" src="docs/assets/dashboard/job-drawer.png" width="420"> | <img alt="Fleet tab: each agent, whether it can run and what is missing" src="docs/assets/dashboard/fleet-dark.png" width="420"> | <img alt="Overview tab at 390 px" src="docs/assets/dashboard/mobile-overview.png" width="180"> |

The screenshots show the real dashboard with the demo data below.

```bash
# Try it locally against deterministic demo data
bun ts/scripts/seed-demo-queue.ts --db /tmp/demo/webhooks.db

# WORKER_ENABLED=false keeps the server from acting on the fictitious PRs
ADMIN_API_TOKEN=demo WEBHOOK_DATABASE_PATH=/tmp/demo/webhooks.db \
  WORKER_ENABLED=false GITHUB_TOKEN=x bun ts/src/webhooks/server.ts
# http://localhost:8080/dashboard/ (token: demo)
```

Set `DASHBOARD_ENABLED=false` to remove the route entirely. Performance numbers
and how to reproduce them: [docs/BENCHMARK.md](docs/BENCHMARK.md).

## Configuration

All configuration comes from environment variables — the annotated list is
`.env.example`, the typed reader is `ts/src/config/settings.ts`.

| Area | Key variables |
|---|---|
| GitHub | `GITHUB_TOKEN` / `GH_PAT`, `GITHUB_OWNER`, `GITHUB_APP_ID`, `GITHUB_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY_PATH`, `GITHUB_WEBHOOK_SECRET` |
| AI | `ENABLE_AI`, `AI_PROVIDER` (`gemini`, `openai`, `ollama`, `litellm`), `AI_MODEL`, per-provider keys |
| Agents | `*_ENABLED` (e.g. `PR_ASSISTANT_ENABLED`, `BUILDER_ENABLED`); former-agent toggles such as `PR_SLA_ENABLED` skip only that stage. `REPO_STANDARDS_MAX_PRS`, `README_MIN_SCORE` |
| PR review and merge | `CHECKS_WAIT_ENABLED`, `CHECKS_WAIT_MAX_MINUTES`, `MERGE_REQUIRE_REVIEW`, `MERGE_LOCAL_CHECKS_ENABLED`, `REVIEW_GATE_MIN_SEVERITY`, `REVIEW_SAST_ENABLED`, `REVIEW_ADVISORIES`, `REVIEW_WAIVE_*` |
| Notifications | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_APPROVER_IDS`, `AI_DAILY_TOKEN_CEILING`, `WEEKLY_REPORT_DAY`, `WEEKLY_REPORT_HOUR` |
| Webhooks and queue | `ADMIN_API_TOKEN`, `DASHBOARD_ENABLED`, `WEBHOOK_DATABASE_PATH`, `WORKER_ENABLED`, `MAX_CONCURRENT_WORKERS`, `QUEUE_*`, `WEBHOOK_RETENTION_DAYS` |
| Behaviour | `AUTOMATION_MODE` (`observe` or `autonomous`), `SIMULATION_MODE`, `AUTONOMY_POLICY_PATH`, `PRIORITIES_PATH`, `AGENT_CONTRACT_REFRESH` |
| opencode | `PIPELINE_FIX_ENABLED`, `PIPELINE_FIX_MAX_ATTEMPTS`, `OPENCODE_*_TIMEOUT_SECONDS`, `OPENCODE_ENV_DENY` |

Telegram, answered only in the owner's private chat (or by `TELEGRAM_APPROVER_IDS`) while the queue worker runs: commands `/status`, `/pr dono/repo#N`, `/pausar [horas]` and `/retomar`; `AI_DAILY_TOKEN_CEILING` (tokens per São Paulo day, needs `AI_USAGE_LOG`) warns at 80%, pauses the bot at 100% and offers a `+50% hoje` button; `WEEKLY_REPORT_DAY` (0 = domingo) and `WEEKLY_REPORT_HOUR` make the server send the weekly balance itself, once per week.

Repository scope is an allowlist in `config/repositories.json`
(`REPOSITORY_ALLOWLIST_PATH`, enforced by `REPOSITORY_ALLOWLIST_ENFORCE`).
Per-repo autonomy can be overridden in the optional file named by
`AUTONOMY_POLICY_PATH`; repositories of `GITHUB_OWNER` merge by default.

### GitHub App setup (step by step)

The webhook server and the agents act as a GitHub App installation, not as
your personal token:

1. Create a GitHub App under the `GITHUB_OWNER` account (Settings →
   Developer settings → GitHub Apps). Grant read/write on **Contents**,
   **Pull requests** and **Issues** — the agents comment, review, push fixes
   and merge through the installation token. Also grant **Checks** read and
   **Commit statuses** read/write: without them GitHub answers 403 on the CI
   of private repositories, so their PRs are reviewed but never merged
   (reason `checks_forbidden`). After changing permissions, accept the request
   on the installation page.
2. Point the App's webhook at this server: URL `https://<host>/webhooks/github`,
   secret equal to `GITHUB_WEBHOOK_SECRET`, and subscribe to `pull_request`,
   `pull_request_review`, `issue_comment`, `check_suite` and `workflow_run`
   (the events in `SUPPORTED_EVENTS`; anything else is acknowledged and ignored).
3. Generate a private key (`.pem`), store it outside the repo and set
   `GITHUB_APP_PRIVATE_KEY_PATH` to it. Install the App on the target
   repositories and copy the numeric IDs into `GITHUB_APP_ID` and
   `GITHUB_INSTALLATION_ID`.
4. Start with `AUTOMATION_MODE=observe`, confirm `GET /health/ready` returns
   200 (it also proves the private key parses), then send a test webhook
   delivery from the App settings page and watch the job appear at
   `/dashboard/` or `GET /api/jobs`.
5. In production set `REQUIRE_BOT_IDENTITY=true` so the server refuses to
   start without the App instead of silently posting as the PAT owner.

When all three App variables are set, the installation token is used for
every GitHub call and `GITHUB_TOKEN`/`GH_PAT` are ignored; partial App
configuration fails fast at startup.

### Admin API (`/api/*`)

Bearer-gated with `ADMIN_API_TOKEN` (or, behind oauth2-proxy, the login in
`DASHBOARD_AUTH_USER` arriving as `X-Forwarded-User`). With neither
configured, every `/api/*` route answers 403.

| Route | Purpose |
|---|---|
| `GET /api/jobs?status=&repo=&q=&limit=&offset=` | List durable jobs (`status` ∈ pending/running/succeeded/failed/blocked) |
| `GET /api/jobs/:id` | One job, including payload, attempts and outcome |
| `POST /api/jobs/:id/reprocess` | Requeue a finished job (409 while running) |
| `POST /api/jobs/reprocess-errored?limit=` | Bulk-requeue blocked jobs whose last error is set |
| `GET /api/overview?hours=` | Queue health, delivery counts and service mode/worker state |
| `GET /api/agents` | Fleet status: why each agent can or cannot run |
| `GET /api/prs?limit=` | Open PRs of `GITHUB_OWNER` (one GitHub search plus the queue), grouped as hold/blocked/draft/running/waiting |
| `GET /api/cost?hours=` | Estimated LLM tokens per agent and skill usage from the `AI_USAGE_LOG` ledger |
| `GET /api/repos` | Health card per repository (AGENTS.md, README score, last CI run of each workflow on the default branch, stale PRs, blocked jobs); cached 5 min, up to 200 repos, most recently pushed first |
| `GET /api/decisions?kind=&hours=&limit=` | Merge decisions with PR, SHA and reason (`merged`, `waived`, `billing_blocked`); newest first, at most 200. Also the "Decisões" tab |
| `GET /api/pause`, `POST /api/pause?hours=N`, `POST /api/pause/resume` | Global pause switch (1 to 24 h). While paused the worker claims nothing, the PR Assistant skips its round and no PR is merged. Also on the dashboard and as Telegram buttons on the "merges sem revisão" alert |
| `GET /api/prs/{owner}/{repo}/{number}/explain` | Why a PR was (not) merged: pipeline state, decision, reasons, job history |

`GET /metrics` (cluster-internal) also exposes `github_assistance_merge_decisions_24h{kind}`:
merges in the last 24 h that were `merged`, `waived` (no model review) or
`billing_blocked` (no CI). Three unreviewed merges within an hour raise a Telegram
alert. The counters live in `merge-decisions.db` next to `WEBHOOK_DATABASE_PATH`.

When the review blocks a PR, its Telegram message carries **Mergear mesmo assim**
(same weight as the owner's `/merge`, pinned to that head SHA) and **Segurar**
(adds the `do-not-merge` label). Taps are read at the start of the next
`pr-assistant` run and are restricted to `TELEGRAM_APPROVER_IDS` (or the owner's
private chat); all buttons share one inbox, `telegram-inbox.db`, next to the
throttle store.

Queue tuning lives in `QUEUE_POLL_INTERVAL_SECONDS`, `QUEUE_LEASE_SECONDS`,
`QUEUE_MAX_ATTEMPTS`, `QUEUE_BACKOFF_SECONDS` and `MAX_CONCURRENT_WORKERS`
(see `.env.example`); `QUEUE_MAX_ATTEMPTS` is the retry bound before a job is
marked `blocked`.

Triage groups blocked jobs by normalized error (numbers, SHAs, URLs and paths
are collapsed, credentials redacted), ranks the recurring causes and suggests
an action for each:

```bash
bun ts/src/cli/queue.ts triage [--hours 168] [--json]
```

Finished or blocked jobs are purged after `QUEUE_RETENTION_DAYS` (30 by default,
`QUEUE_PURGE_ENABLED=false` turns the periodic purge off); pending and running
jobs are never touched. Run it on demand with
`bun ts/src/cli/queue.ts prune [--days N] [--dry-run] [--json]`.

## Durable automation core

GitHub webhooks hit a `Bun.serve` HTTP server, are persisted **atomically** in
SQLite (WAL mode) and processed by a worker with leases, retries and
idempotency — one row per `(kind, key)`, so re-deliveries coalesce instead of
duplicating work. Merges go through a single non-bypassable policy: every check
on the current head SHA must be green, and the SHA is re-validated immediately
before merging (`expectedSha`).

Inspect any decision with:

```bash
bun ts/src/cli/insight.ts explain --pr owner/repo#N
# or GET /api/prs/{owner}/{repo}/{number}/explain
```

Audit the merge counters (`merged`, `waived`, `billing_blocked`) without the dashboard:

```bash
bun ts/src/cli/insight.ts decisions [--hours 168] [--kind waived] [--limit 50] [--json]
```

Portfolio health report (AGENTS.md, README score, CI, stale PRs and blocked
queue jobs), ranked by repo and priority issue; `--strict` exits 1 when any
repo has a problem, and `--input` replays a snapshot saved with `--json`:

```bash
bun ts/src/cli/insight.ts health [--json] [--strict]
bun ts/src/cli/insight.ts health --input snapshot.json
```

Telegram balance of the last 7 days (merges, jobs, AI tokens), safe to schedule weekly; a second trigger inside the window is skipped:

```bash
bun ts/src/cli/insight.ts weekly --send [--hours 168]   # without --send it only prints
```

The branch cleaner records the SHA of every branch it deletes for 30 days and the Telegram report carries a "Restaurar" button per branch (answered on the next PR Assistant round). `BRANCH_CLEANER_DRY_RUN=true` only reports what it would delete.

The queue is designed for **one replica** (single SQLite writer). Health probes
are `GET /health/live` and `GET /health/ready`. States, retry bounds and the
known limitations are documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Deployment

The `Dockerfile` bundles Bun, Node.js, `opencode`, `gitleaks`, `git-filter-repo` and the toolchain,
runs as a non-root user (`appuser`) with `tini` as PID 1, and defaults to the
`pr-assistant` agent. Periodic routines run as Kubernetes CronJobs/Jobs; GitHub
Actions is used for CI and policy checks only.

This repository intentionally has **no cron workflows** — enforced in CI by
`bun ts/scripts/check-no-cron.ts --repo-dir .`. Run the webhook server and the
queue worker as a single replica. From GitHub-hosted runners, point
`LITELLM_API_BASE` at the public ingress (with `/v1`), because the in-cluster
address is not reachable there.

## Development

```bash
cd ts
bun run typecheck   # tsc --noEmit, strict
bun test            # bun:test
```

From the repository root, CI runs the same guard plus a committed-secrets check:

```bash
bun ts/scripts/check-no-cron.ts --repo-dir .
```

CI: `validate.yml` (shared `base-actions` validation, committed-secrets check,
`tsc --noEmit`, `bun test`, no-cron guard), `security.yml` (Gitleaks),
`sast.yml` (Semgrep), `deploy.yml` (Docker image to GHCR).

Code standards — 150-line files, strict typing, DRY/KISS/SOLID, always squash —
are in [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Project layout

```
ts/src/agents/           one folder per agent (agent.ts + instructions.md) + catalog.ts
ts/src/agents/core/      shared agent plumbing, contract, reporting, metrics
ts/src/agents/opencode/  opencode integration (models, runner, local, trace)
ts/src/queue/            durable SQLite job queue and worker (bun:sqlite)
ts/src/webhooks/         Bun.serve webhook server, admin API and dashboard routes
ts/src/insight/          PR decision explanations (CLI + HTTP API)
ts/src/ai/               Gemini / OpenAI / Ollama / LiteLLM clients
ts/src/config/           settings, allowlist, autonomy and priorities
ts/src/cli/              run-agent, queue and insight entrypoints
ts/static/               dashboard (no build step)
ts/scripts/              benchmarks, policy checks and dry-run utilities
ts/tests/                bun test suites
config/                  repositories.json, opencode.json, policy examples
docs/                    ARCHITECTURE.md, BENCHMARK.md, PROJECT_HEALTH.md
```

## Further reading

[AGENTS.md](AGENTS.md) · [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ·
[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) ·
[ROADMAP.md](ROADMAP.md) · [docs/PROJECT_HEALTH.md](docs/PROJECT_HEALTH.md) ·
[REFERENCES.md](REFERENCES.md)
