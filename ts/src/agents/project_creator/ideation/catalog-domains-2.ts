/** Second half of the ideation domain catalog (see catalog.ts). */
import type { Domain } from "./catalog-domains.ts";

export const DOMAINS_B: Domain[] = [
 {
  "name": "home, maker & IoT",
  "kw": [
   "iot",
   "sensor",
   "home",
   "arduino",
   "mqtt"
  ],
  "weight": 1.0,
  "angles": [
   "MQTT message recorder/replayer",
   "energy-usage forecaster from smart-meter data",
   "plant-care scheduler driven by sensor feeds"
  ]
 },
 {
  "name": "productivity & knowledge",
  "kw": [
   "note",
   "task",
   "wiki",
   "pkm",
   "calendar"
  ],
  "weight": 0.9,
  "angles": [
   "meeting-notes to action-items extractor",
   "personal knowledge graph from markdown",
   "time-blocking planner that reads calendar exports"
  ]
 },
 {
  "name": "travel, food & local life",
  "kw": [
   "travel",
   "recipe",
   "food",
   "trip"
  ],
  "weight": 1.0,
  "angles": [
   "recipe scaler with pantry substitution engine",
   "trip-itinerary conflict checker",
   "restaurant-bill splitter with tip/tax rules"
  ]
 },
 {
  "name": "science & numeric computing",
  "kw": [
   "science",
   "physics",
   "stat",
   "simulation"
  ],
  "weight": 1.0,
  "angles": [
   "Monte Carlo simulation playground",
   "unit-aware calculator DSL",
   "A/B-test sample-size and significance toolkit"
  ]
 },
 {
  "name": "accessibility & i18n",
  "kw": [
   "a11y",
   "i18n",
   "translate",
   "locale"
  ],
  "weight": 1.0,
  "angles": [
   "WCAG contrast/audit CLI for design tokens",
   "translation-memory diff tool",
   "pt-BR plain-language rewriter checker"
  ]
 },
 {
  "name": "open-source maintenance",
  "kw": [
   "release",
   "changelog",
   "maintainer",
   "triage"
  ],
  "weight": 1.1,
  "angles": [
   "issue triage scorer",
   "release-notes composer from PR labels",
   "contributor-onboarding health checker"
  ]
 },
 {
  "name": "small-business & freelancing",
  "kw": [
   "invoice",
   "freelanc",
   "mei",
   "crm"
  ],
  "weight": 0.9,
  "angles": [
   "proposal/scope-creep tracker",
   "client-retainer burn-down dashboard",
   "NFS-e/boleto reconciliation helper for MEI"
  ]
 },
 {
  "name": "game modding & server ops",
  "kw": [
   "pawn",
   "amx",
   "cs 1.6",
   "bsp",
   "mod",
   "zplague"
  ],
  "weight": 1.2,
  "angles": [
   "AMX Mod X plugin diff/compat checker",
   "GoldSrc map and BSP inspection tool",
   "game-server log analyzer with per-player timelines",
   "mod installer with rollback"
  ]
 },
 {
  "name": "homelab & Kubernetes ops",
  "kw": [
   "k8s",
   "kubernetes",
   "pod",
   "homelab",
   "cluster",
   "docker"
  ],
  "weight": 1.1,
  "angles": [
   "one-screen verdict for a failing workload",
   "CronJob drift and missed-run detector",
   "manifest vs. live cluster diff explainer",
   "resource right-sizing report from real usage"
  ]
 },
 {
  "name": "finance (niche only)",
  "kw": [
   "financ",
   "expense",
   "budget",
   "wallet",
   "invest"
  ],
  "weight": 0.25,
  "angles": [
   "FIFO/average-cost capital-gains calculator for B3 trades",
   "subscription-price-hike detector from bank CSV exports"
  ]
 }
];
