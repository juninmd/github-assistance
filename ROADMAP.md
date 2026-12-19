# 🗺️ ROADMAP.md - Github Assistance Evolution

## 🏁 Phase 1: Core Foundation ✅
- [x] Initial scaffolding and repository setup.
- [x] Basic architecture and structural implementation.
- [x] Antigravity documentation alignment.

## 🚧 Phase 2: Refinement & Depth ✅
- [x] Agent implementations (8 agents declared in `ts/src/agents/catalog.ts`, run via `run-agent`).
- [x] Broad Bun test suite (`bun test`) covering agents, queue, webhooks and git flows.
- [x] Durable queue, non-bypassable safe-merge policy, and insight layer.

## 🚀 Phase 3: Polish & Scale (Current)
- [ ] **Modularity**: keep modules under the 150-line guideline (see `AGENTS.md`);
      new oversized files are split along existing seams, as in #436.
- [ ] **Coverage**: raise the lowest modules (see the coverage report for the lowest ones).
- [ ] **Configuration**: keep every documented `.env.example` value wired to
      `ts/src/config/settings.ts` (regression test now guards the agent toggles).
- [x] **Single source of truth**: agent catalog drives registry, toggles,
      orchestration, entry points and the dashboard.
- [x] **Visibility**: control-room dashboard + admin API over the durable queue.
- [x] **Performance**: lazy AI providers, indexed queue and cached SQLite connections
      (see `docs/BENCHMARK.md`).
- [x] **Release automation**: fully automated Docker image publish pipeline.

## 🎯 v1.0 Milestone
A robust, stable, and Antigravity-compliant project ready for scale.
