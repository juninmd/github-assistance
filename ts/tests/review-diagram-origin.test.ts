import { expect, test } from "bun:test";
import { buildOriginMetadata } from "../src/agents/core/utils.ts";
import { buildReviewComment, cleanDiagram, mkVerdict, parseReview } from "../src/agents/pr_assistant/review-verdict.ts";

test("review comment renders improvements as non-blocking suggestions", () => {
  const v = parseReview(JSON.stringify({ verdict: "APPROVE", summary: "ok", improvements: ["Extraia o parser para um módulo", { issue: "Cubra o caso vazio com teste" }, ""] }))!;
  expect(v.improvements).toEqual(["Extraia o parser para um módulo", "Cubra o caso vazio com teste"]);
  const body = buildReviewComment(v);
  expect(body).toContain("### 💡 Melhorias");
  expect(body).toContain("- Extraia o parser para um módulo");
  expect(body).toContain("*Comentário consultivo — não bloqueia o merge.*");
});
test("merge notices carry no model line; AI output keeps it", () => {
  expect(buildOriginMetadata("pr_assistant", null)).not.toContain("Modelo");
  expect(buildOriginMetadata("pr_assistant", "x/y")).toContain("`x/y`");
});
test("review comment renders a valid mermaid block after the summary and drops invalid ones", () => {
  const body = buildReviewComment(mkVerdict({ verdict: "APPROVE", summary: "ok", diagram: "flowchart TD\n A-->B" }));
  expect(body.indexOf("**Resumo:**")).toBeLessThan(body.indexOf("```mermaid"));
  expect(body.indexOf("```mermaid")).toBeLessThan(body.indexOf("### 🔎 Achados"));
  expect(cleanDiagram("<script>x</script>")).toBeUndefined();
  expect(cleanDiagram("```mermaid\nsequenceDiagram\nA->>B: hi\n```")).toStartWith("sequenceDiagram");
  expect(buildReviewComment(mkVerdict({ verdict: "APPROVE", summary: "ok" }))).not.toContain("mermaid");
});
