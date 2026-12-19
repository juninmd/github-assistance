# Project Health

This document records repository health findings and follow-ups.

## Detected Surface

- Bun + TypeScript service and agents (`ts/`)
- GitHub Actions workflows (`validate.yml`, `security.yml`, `sast.yml`, `deploy.yml`, `release-drafter.yml`)
- Docker image (`Dockerfile`)
- Durable SQLite job queue and Kubernetes CronJobs/Jobs

## Automation Added Or Confirmed

- Security policy: `SECURITY.md` present.
- Dependabot: not configured (no `.github/dependabot.yml`); dependency updates run through the `dependency-manager` agent.
- EditorConfig: `.editorconfig` present.
- Pull request quality checklist: `.github/pull_request_template.md` present.
- CI: `validate.yml` runs typecheck, tests and the no-cron guard; `security.yml` runs Gitleaks; `sast.yml` runs Semgrep; `deploy.yml` publishes the Docker image.

## Available Root Commands

- No root `package.json`; scripts live in `ts/package.json` (`test`, `typecheck`, `run-agent`, `webhook-server`, `queue`, `pr-insight`). Run them from `ts/`.

## Improvement Plan

1. Keep dependency drift visible through the `dependency-manager` agent and grouped PRs.
2. Keep runtime secrets out of git through the push guard and secret scanning.
3. Use `.editorconfig` to reduce formatting churn across agents and local editors.
4. Treat this file as the lightweight audit entry for future improvements.

## Suggested Next Improvements

- Add project-specific workflow checks once the default branch is stable.
- Keep security scanning enabled in CI (Gitleaks + Semgrep + push-guard tools).
- Convert repeated manual setup notes into reproducible scripts.
- Add structured logging and health endpoints to any new long-running services.

## Configuration and Docs Parity Notes

- `ts/src/config/settings.ts` is the source of truth for defaults such as
  `DEFAULT_LITELLM_API_BASE` and `DEFAULT_OLLAMA_MODEL`; agents import these instead
  of repeating literals.
- `.env.example` documents the environment variables used by the code; a regression
  test fails if variables drift again.
- Attribution is emitted through `ts/src/agents/core/utils.ts` (`buildOriginMetadata`).
- `ts/src/config/allowlist.ts` uses the structured logger.
- Several modules still exceed the 150-line guideline; splitting them is tracked in
  `ROADMAP.md`.
