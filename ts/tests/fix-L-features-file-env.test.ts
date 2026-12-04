import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { applyFeaturesFile } from "../src/config/features.ts";
import { settingsFromEnv } from "../src/config/settings.ts";
import { tmp } from "./helpers.ts";

const writeFeatures = async (body: string) => {
  const file = join(tmp(), "features.toml");
  await Bun.write(file, body);
  return file;
};

describe("FEATURES_FILE from the env object passed in", () => {
  test("applyFeaturesFile honours FEATURES_FILE in the supplied env, not process.env", async () => {
    const file = await writeFeatures('[env]\nFIX_FEATURE_FLAG = "on"\n');
    const env: Record<string, string | undefined> = { FEATURES_FILE: file };
    const applied = applyFeaturesFile(undefined, env);
    expect(applied).toEqual(["FIX_FEATURE_FLAG"]);
    expect(env.FIX_FEATURE_FLAG).toBe("on");
  });

  test("settingsFromEnv picks up the features file named in the env it receives", async () => {
    const file = await writeFeatures('[env]\nFIX_SETTINGS_FLAG = "yes"\n');
    const env: Record<string, string | undefined> = { FEATURES_FILE: file, GITHUB_TOKEN: "test-token" };
    await settingsFromEnv(env as any);
    expect(env.FIX_SETTINGS_FLAG).toBe("yes");
  });
});
