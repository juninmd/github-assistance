# GitHub Assistance — Bun + TypeScript

Implementação oficial em Bun + TypeScript. Ferramentas externas (opencode, gitleaks, semgrep, trufflehog, git-filter-repo…) são invocadas como binários.

```bash
cd ts && bun install
bun test                              # suíte bun:test
bun run typecheck                     # tsc --noEmit, strict
bun src/webhooks/server.ts            # webhooks + API admin + dashboard (:8080)
bun src/cli/queue.ts worker --once    # worker da fila
bun src/cli/queue.ts triage [--hours N] [--json]   # agrupa bloqueios e sugere ação
bun src/cli/run-agent.ts <agente>     # agente do catálogo (ou all)
bun src/cli/insight.ts explain --pr owner/repo#n
bun scripts/benchmark.ts              # benchmark, check-no-cron, review-dry-run, …
```

## Paridade

| Área | Bun/TS |
|---|---|
| Config (features.toml, settings, allowlist, autonomy, priorities), catálogo, fleet | ✅ |
| Fila durável (`bun:sqlite`, WAL, leases, retries) | ✅ |
| Webhooks, API admin, retenção, throttle, GitHub App (JWT RS256), dashboard | ✅ (`Bun.serve`, sem FastAPI/PyJWT) |
| Cliente GitHub (REST cru), rate limiter, Telegram, IA/usage, opencode | ✅ |
| Agentes do catálogo: 8 ativos + estágios e aliases dos antigos nomes | ✅ |
| Insight/CLI, scripts, guarda de env documentadas | ✅ |
| `Dockerfile` + workflows em `.github/workflows/` | ✅ |

## Melhorias na implementação
- Pipeline de review com clone real: patch → revisão independente do fix → push só se aprovado.
- `git -c http…extraheader` antes do subcomando; push de fix e proteção de hooks alinhados.
- Workers com pool e semáforo para sessões opencode; orçamento de reviews por rodada.
- TypeScript estrito, zero dependências de runtime (fetch/sqlite/serve nativos do Bun).
- Teste que garante que toda variável de ambiente usada está documentada em `.env.example`.

## Cobertura de testes
A suíte em `ts/tests/` cobre núcleo, fila, webhooks, PR assistant (políticas, veredito, gate, e2e com git real), agentes, insight e CLIs. Rode `cd ts && bun test` para o número atual de testes.

Node permanece na imagem: `build_check` e o fixer de pipeline rodam `npm` nos clones.
