import { expect, test } from "bun:test";
import { testSettings } from "./helpers.ts";

// A blank AI_MODEL= placeholder in .env must not hide the OLLAMA_MODEL the user set.
test("blank AI_MODEL does not suppress OLLAMA_MODEL for the ollama provider", async () => {
  const s = await testSettings({ ENABLE_AI: "true", AI_PROVIDER: "ollama", AI_MODEL: "", OLLAMA_MODEL: "llama3" });
  expect(s.aiModel).toBe("llama3");
});
test("an unset or blank OLLAMA_MODEL still falls back to the provider default", async () => {
  expect((await testSettings({ ENABLE_AI: "true", AI_PROVIDER: "ollama", AI_MODEL: "", OLLAMA_MODEL: "" })).aiModel).toBe("qwen3:1.7b");
  expect((await testSettings({ ENABLE_AI: "true", AI_PROVIDER: "ollama", AI_MODEL: "   " })).aiModel).toBe("qwen3:1.7b");
});
