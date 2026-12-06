/** Creative building blocks used to seed project ideation (domains, archetypes, twists). Generated from the Python catalog. */
export type Archetype = { name: string; desc: string; stacks: string[] };
import type { Domain } from "./catalog-domains.ts";
import { DOMAINS_A } from "./catalog-domains.ts";
import { DOMAINS_B } from "./catalog-domains-2.ts";
export { DOMAINS_A } from "./catalog-domains.ts";
export { DOMAINS_B } from "./catalog-domains-2.ts";
export type { Domain } from "./catalog-domains.ts";

export const DOMAINS: Domain[] = [...DOMAINS_A, ...DOMAINS_B];

export const ARCHETYPES: Archetype[] = [
 {
  "name": "CLI tool",
  "desc": "single-purpose command-line tool with subcommands, JSON/table output",
  "stacks": [
   "Go",
   "Rust",
   "Python + Typer",
   "Node.js + TypeScript"
  ]
 },
 {
  "name": "reusable library + demo",
  "desc": "well-typed library with a runnable demo and API docs",
  "stacks": [
   "Python",
   "TypeScript",
   "Go",
   "Rust"
  ]
 },
 {
  "name": "HTTP API service",
  "desc": "REST/JSON service with OpenAPI spec, persistence and auth",
  "stacks": [
   "Python + FastAPI",
   "Go + chi",
   "Node.js + Fastify"
  ]
 },
 {
  "name": "terminal UI app",
  "desc": "interactive TUI with keyboard navigation",
  "stacks": [
   "Python + Textual",
   "Go + Bubble Tea",
   "Rust + Ratatui"
  ]
 },
 {
  "name": "web app (static/PWA)",
  "desc": "offline-capable single-page app, no backend needed",
  "stacks": [
   "TypeScript + Vite",
   "Svelte",
   "React + Vite"
  ]
 },
 {
  "name": "bot / automation",
  "desc": "event-driven bot for Telegram, Discord or GitHub",
  "stacks": [
   "Python",
   "Node.js + TypeScript"
  ]
 },
 {
  "name": "GitHub Action / CI tool",
  "desc": "composite or JS action with fixtures and docs",
  "stacks": [
   "TypeScript",
   "Python"
  ]
 },
 {
  "name": "MCP server",
  "desc": "Model Context Protocol server exposing tools/resources for one niche",
  "stacks": [
   "TypeScript",
   "Python"
  ]
 },
 {
  "name": "data pipeline / analyzer",
  "desc": "reproducible ingest-transform-report job with sample data",
  "stacks": [
   "Python + DuckDB",
   "Go",
   "Rust + Polars"
  ]
 },
 {
  "name": "browser extension",
  "desc": "MV3 extension with options page and tests",
  "stacks": [
   "TypeScript + Vite"
  ]
 },
 {
  "name": "desktop app (Tauri)",
  "desc": "small native-feeling desktop app: Rust core, web UI, runs offline",
  "stacks": [
   "Tauri 2 + React + Tailwind",
   "Tauri 2 + Svelte",
   "Rust + Tauri 2"
  ]
 },
 {
  "name": "Claude Code plugin / skill",
  "desc": "plugin with slash commands, hooks or a skill for one workflow",
  "stacks": [
   "TypeScript",
   "Python"
  ]
 },
 {
  "name": "Telegram digest / alert agent",
  "desc": "scheduled job: fetch a source, dedupe, summarize, push to Telegram",
  "stacks": [
   "Bun + TypeScript",
   "Python"
  ]
 }
];

/** Constraints that force a distinctive product shape. */
export const TWISTS: string[] = [
 "must work fully offline with zero external services",
 "must ship with a realistic bundled sample dataset and a one-command demo",
 "must be scriptable: every feature reachable via stable machine-readable output",
 "must include a plugin/extension point with at least two built-in plugins",
 "must explain its results (every output carries the 'why')",
 "must be usable by a non-technical person in under two minutes",
 "must be deterministic and reproducible (seeded, snapshot-tested)",
 "must integrate with a real public API or open dataset (with recorded fixtures for tests)"
];
