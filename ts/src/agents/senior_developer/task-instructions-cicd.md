# Task: CI/CD Pipeline Setup for {{repository}}

## Identified Improvements
{{improvements}}

## CI/CD Requirements

> ⛔ **PROHIBITED — no scheduled (cron) triggers.** Never add `on: schedule:`
> / `- cron:` to any workflow. Cron-triggered Actions run forever on
> GitHub-hosted runners — even on idle repos — and waste Actions minutes. Use
> only event-driven triggers (`push`, `pull_request`, `workflow_dispatch`,
> `workflow_call`, repository/webhook events). If a job must run periodically,
> delegate it to the central orchestrator instead of adding cron here.

### 1. Pipeline Documentation and Configuration
Do not create or modify any file under `.github/workflows/`. Improve the existing
pipeline documentation and configuration instead: document the lint, test, build and
deploy steps the project already has (README / CONTRIBUTING), and fix gaps in
existing config (lint, test, build scripts) that the identified improvements point to.

### 2. Testing Requirements
- [ ] Minimum 80% code coverage
- [ ] Unit tests for all business logic
- [ ] Integration tests for API endpoints
- [ ] E2E tests for critical user flows
- [ ] Test reports generated and uploaded

### 3. Quality Gates
- [ ] Linting (ESLint/Pylint/equivalent)
- [ ] Type checking (TypeScript/mypy)
- [ ] Code formatting (Prettier/Black)
- [ ] Security scanning (Snyk/SAST tools)
- [ ] Dependency vulnerability checks

### 4. Build Process
- [ ] Optimize build artifacts
- [ ] Generate source maps (for debugging)
- [ ] Minification and bundling
- [ ] Asset optimization (images, fonts)
- [ ] Build artifact versioning

### 5. Deployment Strategy
- [ ] Automated deployment to staging on PR merge
- [ ] Manual approval for production deployment
- [ ] Rollback capability
- [ ] Health checks post-deployment
- [ ] Deployment notifications

### 6. Monitoring & Alerts
- [ ] Build status badges in README
- [ ] Slack/Email notifications on failures
- [ ] Performance monitoring integration
- [ ] Error tracking (Sentry/similar)

### 7. Documentation
- [ ] Update README with badge and build instructions
- [ ] Document deployment process
- [ ] Add CONTRIBUTING.md with CI/CD guidelines
- [ ] Environment variables documentation

## Language-Specific Additions

### For Node.js/JavaScript
- Use `package-lock.json` or `yarn.lock`
- Cache `node_modules` in CI
- Run `npm audit`

### For Python
- Use `requirements.txt` with pinned versions
- Cache pip dependencies
- Run `safety check` or `pip-audit`

### For Go
- Use Go modules
- Run `go vet` and `golangci-lint`

### For Java
- Use Maven/Gradle with dependency locking
- Run SpotBugs/PMD

## Success Criteria
- All CI/CD stages pass
- Documentation complete
- Build time < 10 minutes
- All quality gates enforced
- PR with detailed description of pipeline

Open a PR with the pipeline documentation and configuration improvements.
