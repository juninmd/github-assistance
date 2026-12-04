import { describe, expect, test } from "bun:test";
import { MarketResearcher } from "../src/agents/project_creator/ideation/research.ts";

const html = [
  '<div class="result"><a rel="nofollow" class="result__a" href="https://a.example">Alpha</a></div>',
  '<div class="result"><a rel="nofollow" class="result__a" href="https://b.example">Beta</a>',
  '<a class="result__snippet" href="https://b.example">Beta snippet</a></div>',
].join("\n");

describe("DDG web results", () => {
  test("a result without a snippet does not take the next result's snippet", async () => {
    const httpGet = async () => ({ ok: true, status: 200, text: async () => html });
    const gh: any = { get: async () => ({ items: [] }), getReadme: async () => null, listContents: async () => [] };
    const r = new MarketResearcher(gh, () => {}, httpGet as any);
    const out = await r.research(["notes sync"], "me");
    expect(out.web).toEqual([
      { title: "Alpha", url: "https://a.example", snippet: "" },
      { title: "Beta", url: "https://b.example", snippet: "Beta snippet" },
    ]);
  });
});
