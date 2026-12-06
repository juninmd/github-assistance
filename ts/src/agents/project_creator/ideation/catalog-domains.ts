/** Creative building blocks used to seed project ideation (domains, archetypes, twists). Generated from the Python catalog. */
export type Domain = { name: string; kw: string[]; angles: string[]; weight: number };
export const DOMAINS_A: Domain[] = [
 {
  "name": "developer tooling",
  "kw": [
   "cli",
   "dev",
   "lint",
   "git"
  ],
  "weight": 1.0,
  "angles": [
   "commit archaeology and code-ownership insight",
   "local-first log/trace explorer",
   "monorepo impact analysis",
   "flaky-test hunting",
   "dependency license auditing"
  ]
 },
 {
  "name": "observability & SRE",
  "kw": [
   "metric",
   "monitor",
   "trace",
   "alert"
  ],
  "weight": 1.0,
  "angles": [
   "SLO burn-rate calculator",
   "incident timeline reconstruction",
   "cron/job drift detector",
   "synthetic uptime probes from a single binary"
  ]
 },
 {
  "name": "security & privacy",
  "kw": [
   "secret",
   "security",
   "privacy",
   "vuln"
  ],
  "weight": 1.0,
  "angles": [
   "SBOM diffing between releases",
   "exposed-config scanner for IaC",
   "personal data-broker opt-out tracker",
   "GitHub Actions permission auditor"
  ]
 },
 {
  "name": "AI/LLM engineering",
  "kw": [
   "llm",
   "prompt",
   "agent",
   "rag",
   "ai"
  ],
  "weight": 1.2,
  "angles": [
   "prompt regression test harness",
   "LLM cost/latency benchmark runner",
   "MCP server for a niche data source",
   "eval dataset builder from real logs",
   "guardrail/PII redaction proxy"
  ]
 },
 {
  "name": "data engineering",
  "kw": [
   "etl",
   "pipeline",
   "dataset",
   "csv",
   "parquet"
  ],
  "weight": 1.0,
  "angles": [
   "schema drift detector for CSV/JSON feeds",
   "tiny columnar data-diff tool",
   "open-data harmonizer for Brazilian government datasets"
  ]
 },
 {
  "name": "education & learning",
  "kw": [
   "learn",
   "study",
   "quiz",
   "course"
  ],
  "weight": 1.0,
  "angles": [
   "spaced-repetition for code snippets",
   "adaptive exercise generator for SQL",
   "reading-list scheduler with progress analytics"
  ]
 },
 {
  "name": "health & wellbeing",
  "kw": [
   "health",
   "fitness",
   "sleep",
   "habit"
  ],
  "weight": 0.8,
  "angles": [
   "sleep-debt estimator from wearable exports",
   "medication reminder with interaction notes",
   "ergonomics/break coach for developers"
  ]
 },
 {
  "name": "civic tech & Brazil",
  "kw": [
   "gov",
   "civic",
   "sus",
   "cep",
   "ibge"
  ],
  "weight": 1.3,
  "angles": [
   "public-transparency portal scraper with alerts",
   "electoral/legislative tracker",
   "CEP/IBGE/ANATEL open-data toolkit",
   "Brazilian holiday & business-day engine"
  ]
 },
 {
  "name": "creative & media",
  "kw": [
   "music",
   "video",
   "image",
   "audio",
   "art"
  ],
  "weight": 1.0,
  "angles": [
   "generative palette/typography tool",
   "podcast chapter & show-notes generator",
   "procedural pixel-art sprite studio",
   "subtitle sync/fix toolkit"
  ]
 },
 {
  "name": "games & play",
  "kw": [
   "game",
   "rpg",
   "puzzle",
   "play"
  ],
  "weight": 1.0,
  "angles": [
   "tabletop RPG campaign manager",
   "terminal roguelike with daily seeds",
   "puzzle generator with solver and difficulty rating"
  ]
 },
];
