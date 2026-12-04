import { expect, test } from "bun:test";
import { settingsFromEnv } from "../src/config/settings.ts";

// A blank GITHUB_OWNER= line must fall back to the default owner, as autonomy.ts already does;
// an empty owner builds repo names like "/repo" for agents.
test("blank GITHUB_OWNER falls back to the default owner", async () => {
  const s = await settingsFromEnv({ GITHUB_TOKEN: "t", GITHUB_OWNER: "" } as any);
  expect(s.githubOwner).toBe("juninmd");
});

test("whitespace-only GITHUB_OWNER falls back to the default owner", async () => {
  const s = await settingsFromEnv({ GITHUB_TOKEN: "t", GITHUB_OWNER: "   " } as any);
  expect(s.githubOwner).toBe("juninmd");
});

test("a configured GITHUB_OWNER is kept", async () => {
  const s = await settingsFromEnv({ GITHUB_TOKEN: "t", GITHUB_OWNER: "acme" } as any);
  expect(s.githubOwner).toBe("acme");
});
