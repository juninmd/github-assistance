# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 3.x     | :white_check_mark: |
| < 3.0   | :x:                |

## Reporting a Vulnerability

We take the security of github-assistance seriously. If you believe you have found a security vulnerability, please **do not** open a public issue. Instead, report it privately.

### How to Report

1. **Telegram**: Send a direct message to the project maintainer (available via the project's Telegram group)
2. **GitHub Security Advisories**: Use the "Report a vulnerability" feature under the repository's Security tab
3. **Email**: Contact the repository owner directly through GitHub

Please include:
- A description of the vulnerability
- Steps to reproduce
- Potential impact
- Any suggested fixes (if known)

### What to Expect

- **Acknowledgment**: Within 48 hours of your report
- **Initial Assessment**: Within 5 business days
- **Fix Timeline**: Depends on severity, but typically:
  - Critical: within 24-48 hours
  - High: within 1 week
  - Medium: within 2 weeks
  - Low: within 30 days

## Security Measures

This project implements the following security measures:

### Secret Detection
- **Gitleaks**: CI scanning on push/PR; periodic portfolio scans run as Kubernetes CronJobs of `secret-guard` (no `schedule` workflow triggers)
- **Secret Guard / Remover agents**: classify findings and remediate real secrets; history rewrites require the owner's explicit approval and create a backup bundle first
- **Redaction**: tokens and URL credentials are scrubbed from logs, results, reports and child-process environments (`ts/src/utils/secure-git.ts`, `ts/src/utils/logger.ts`)
- **Comprehensive .gitignore**: secret file patterns covering env files, keys, certificates, keystores, cloud credentials and more

### SAST & Code Quality
- **TypeScript strict type checking**: `tsc --noEmit` in CI
- **Semgrep SAST**: shared `base-actions` reusable workflow (`.github/workflows/sast.yml`)
- **Push-guard scanners**: Gitleaks, Trivy and Semgrep on agent PR clones; optional and fail-open for extra findings
- **Tests**: `bun test` executes the Bun test suite in CI

### CI/CD Security
- **Least-privilege permissions**: workflows use minimal GitHub token scopes
- **Dependency management**: `dependency-manager` agent opens grouped, tested upgrade PRs; `bun.lock` pins the Bun toolchain
- **Docker image**: non-root `appuser`, `tini` as PID 1, pinned Bun base image, `git-filter-repo`, `gitleaks`, `opencode`, Node and Semgrep installed at build time (no runtime binary downloads)
- **No secrets in code**: sensitive values come from environment variables or GitHub Secrets
- **No cron-scheduled workflows policy**: scheduled (`on: schedule:` / `- cron:`) GitHub Actions are prohibited. Enforced in CI and pre-commit by `bun ts/scripts/check-no-cron.ts --repo-dir .` and portfolio-wide by the Security Scanner agent. Route periodic work through Kubernetes CronJobs/Jobs instead.

### Dependency Management
- Automated updates through the `dependency-manager` agent and grouped PRs
- Lockfile pinning with `bun.lock`

### Infrastructure
- Non-root user (`appuser`) in Docker containers
- Minimal Debian-based `oven/bun:1.4-slim` image with only the required toolchain
- Regular security updates for base images
- Input validation on all user-facing endpoints

## OWASP Top 10 Compliance

This project addresses the OWASP Top 10 (2021) as follows:

1. **Broken Access Control** - Repository allowlist enforces scope; least-privilege CI tokens per workflow; `/api/*` requires `ADMIN_API_TOKEN` or the proxy-injected `DASHBOARD_AUTH_USER`
2. **Cryptographic Failures** - No custom crypto implementations; secrets handled exclusively via environment variables and GitHub Secrets
3. **Injection** - Parameterized SQLite queries and typed GitHub/HTTP clients; input validation on user-facing endpoints
4. **Insecure Design** - Security scanner agent proactively detects exposures; policy gates fail closed (allowlist, autonomy, AGENTS.md and credential gates)
5. **Security Misconfiguration** - Hardened Dockerfile with non-root user; strict CSP on the dashboard; comprehensive .gitignore
6. **Vulnerable and Outdated Components** - Dependency manager tracks outdated packages and CVEs; Bun lockfile pins exact versions
7. **Identification and Authentication Failures** - GitHub App authentication when configured, PAT fallback only with a warning; secrets loaded from environment
8. **Software and Data Integrity Failures** - Supply-chain risk reduced by pinned lockfile and frozen installs in CI
9. **Security Logging and Monitoring** - Structured logs with redaction and correlation IDs; Telegram notifications for critical events; health endpoints
10. **SSRF** - Agent network calls target explicit GitHub, model-provider and Telegram endpoints; no user-controlled URL fetching in the server

## Security.txt

See `security.txt` (if present) for contact information.

## Responsible Disclosure

We kindly ask that you:
- Give us reasonable time to fix the issue before public disclosure
- Make every effort to avoid privacy violations, data destruction, and service interruption
- Provide clear and concise reproduction steps
