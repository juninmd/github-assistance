import { expect, test } from "bun:test";
import { detectEcosystems } from "../src/agents/dependency_manager/detect.ts";

// Bun 1.2+ writes bun.lock (text); missing it reported a Bun project as "sem lockfile".
test("detects the Bun text lockfile for a node project", () => {
  const [node] = detectEcosystems(["package.json", "bun.lock"]);
  expect(node.name).toBe("node");
  expect(node.lockfile).toBe("bun.lock");
});
