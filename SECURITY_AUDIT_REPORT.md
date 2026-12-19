# Security Audit Report for github-assistance

Scope: controls that exist in this repository today (Bun + TypeScript). Each claim
points at the file that backs it; anything not listed here is not configured.
Policy and reporting live in [SECURITY.md](SECURITY.md).

## Controls in place

| Area | Control | Evidence |
|---|---|---|
| Secrets | Gitleaks on push and manual dispatch (no `schedule`, by policy) | `.github/workflows/security.yml`, `.gitleaks.toml` |
| Secrets | Secret-guard agent: scan, plus history rewrite only after owner approval | `ts/src/agents/secret_guard/`, `ts/src/agents/secret_remover/approval.ts` |
| Secrets | Redaction of secrets in logs, results and reports | `ts/src/utils/secure-git.ts`, `ts/src/utils/secret-scan.ts` |
| Secrets | `.gitignore` excludes env files, keys and certificates | `.gitignore` |
| Code | SAST via the shared reusable workflow | `.github/workflows/sast.yml` |
| Code | Strict TypeScript and `bun test` in CI | `.github/workflows/validate.yml` |
| Code | Webhook HMAC check, body cap and admin token throttle | `ts/src/webhooks/` |
| Scope | Repository allowlist and per-repo autonomy policy | `config/repositories.json`, `ts/src/config/` |
| CI | No cron workflows, enforced by a guard | `ts/scripts/check-no-cron.ts` |
| Container | Non-root `appuser`, `tini` as PID 1 | `Dockerfile` |

## Not configured

- **Dependabot**: there is no `.github/dependabot.yml`. Dependency updates come from
  the `dependency-manager` agent.
- **CodeQL**: no CodeQL workflow. SAST runs through `sast.yml`.
- **Scheduled secret scan**: none in GitHub Actions, because the repository forbids
  `schedule` triggers. Periodic scans run as Kubernetes CronJobs of `secret-guard`.
- **Dependency audit**: the `dependency-manager` agent detects outdated packages and CVEs and opens one grouped, tested PR; dependencies are pinned in `ts/bun.lock`.

## Recommendations

1. Decide whether Dependabot should complement the `dependency-manager` agent.
2. Pin the actions in `.github/workflows/` to commit SHAs instead of `@main`.
3. Re-run this review after each change to the controls above, and keep this table in sync.
