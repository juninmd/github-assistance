import { expect, test } from "bun:test";
import { scanWorkflowText } from "../src/agents/security_scanner/workflow-policy.ts";

test("a step name or value that merely contains 'cron:' is not a schedule", () => {
  expect(scanWorkflowText("      - name: Fix cron: bug", "ci.yml")).toEqual([]);
  expect(scanWorkflowText("      run: echo cron: nope", "ci.yml")).toEqual([]);
});

test("real schedule declarations are still reported (block, flow and quoted forms)", () => {
  const block = "on:\n  schedule:\n    - cron: '0 1 * * *'\n";
  const flow = "on:\n  schedule: [{ cron: \"0 1 * * *\" }]\n";
  const quoted = "on:\n  schedule:\n    - \"cron\": \"0 1 * * *\"\n";
  expect(scanWorkflowText(block, "a.yml")).toEqual([{ file: "a.yml", line: 3, cron: "0 1 * * *" }]);
  expect(scanWorkflowText(flow, "b.yml")).toEqual([{ file: "b.yml", line: 2, cron: "0 1 * * *" }]);
  expect(scanWorkflowText(quoted, "c.yml")).toEqual([{ file: "c.yml", line: 3, cron: "0 1 * * *" }]);
});
