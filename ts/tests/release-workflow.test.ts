/** Runs the real publish step of release.yml with a stub `gh`: only a published release may stop it, never a draft. */
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeExecutable, IS_WIN, tmp } from "./helpers.ts";

const workflow = readFileSync(join(import.meta.dir, "../../.github/workflows/release.yml"), "utf8");
const publish = (Bun.YAML.parse(workflow) as any).jobs.release.steps.find((s: any) => s.env?.TAG).run as string;

/** `release view` finds drafts, the by-tag endpoint only published releases, as on GitHub. */
const GH = `#!/bin/sh
case "$1 $2" in
  "release view") [ -n "$DRAFT$PUBLISHED" ] ;;
  "api repos/o/r/releases/tags/v0.1.2") [ -n "$PUBLISHED" ] ;;
  "release create") echo "$@" > "$OUT" ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac`;

function run(state: { DRAFT?: string; PUBLISHED?: string }) {
  const dir = tmp(), OUT = join(dir, "created");
  fakeExecutable(dir, "gh", GH, "");
  writeFileSync(join(dir, "release-notes.md"), "notes");
  const env = { PATH: `${dir}:${process.env.PATH}`, TAG: "v0.1.2", GITHUB_SHA: "abc", GITHUB_REPOSITORY: "o/r", OUT, ...state };
  const r = Bun.spawnSync(["bash", "-e", "-c", publish], { cwd: dir, env });
  return { code: r.exitCode, log: r.stdout.toString(), created: existsSync(OUT) ? readFileSync(OUT, "utf8").trim() : null };
}

test.skipIf(IS_WIN)("a draft with the same number does not stop the release", () => {
  const created = "release create v0.1.2 --target abc --title v0.1.2 --notes-file release-notes.md";
  expect(run({ DRAFT: "1" })).toEqual({ code: 0, log: "", created });
  expect(run({}).created).toBe(created);
});

test.skipIf(IS_WIN)("a published version is never released twice, with or without a draft", () => {
  for (const state of [{ PUBLISHED: "1" }, { PUBLISHED: "1", DRAFT: "1" }]) {
    const r = run(state);
    expect([r.code, r.created]).toEqual([0, null]);
    expect(r.log).toContain("já publicada");
  }
});
