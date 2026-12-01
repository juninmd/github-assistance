/** Lockfiles are regenerated from the merged manifest, never merged by hand or by a model. */
import { basename } from "node:path";

export const LOCKFILE_COMMANDS: Record<string, string[]> = {
  "pnpm-lock.yaml": ["pnpm", "install", "--lockfile-only", "--ignore-scripts"],
  "yarn.lock": ["yarn", "install", "--mode", "update-lockfile"],
  "package-lock.json": ["npm", "install", "--package-lock-only", "--ignore-scripts"],
  "bun.lock": ["bun", "install", "--lockfile-only", "--ignore-scripts"],
};
const OTHER_LOCKFILES = new Set(["cargo.lock", "poetry.lock", "uv.lock", "pipfile.lock", "composer.lock", "gemfile.lock", "go.sum", "pubspec.lock",
  "packages.lock.json", "flake.lock", "podfile.lock", "bun.lockb", "npm-shrinkwrap.json"]);
export const canRegenerate = (path: string) => basename(path) in LOCKFILE_COMMANDS;
export const isLockfile = (path: string) => canRegenerate(path) || OTHER_LOCKFILES.has(basename(path).toLowerCase());
