import { describe, expect, test } from "bun:test";
import { MarketResearcher } from "../src/agents/project_creator/ideation/research.ts";

const html = (title: string) =>
  `<a class="result__a" href="https://x">${title}</a><a class="result__snippet">s</a>`;

describe("web search entity decoding", () => {
  test("a double-escaped entity is decoded exactly once", async () => {
    const httpGet = async () => ({ ok: true, status: 200, text: async () => html("x &amp;lt;y") });
    const gh = { get: async () => { throw new Error("offline"); }, getReadme: async () => ({ content: "" }), listContents: async () => [] };
    const r = await new MarketResearcher(gh as any, () => {}, httpGet as any).research(["q"], "me");
    expect(r.web[0].title).toBe("x &lt;y");
  });

  test("&amp;quot; is not turned into a quote character", async () => {
    const httpGet = async () => ({ ok: true, status: 200, text: async () => html("say &amp;quot;hi&amp;quot;") });
    const gh = { get: async () => { throw new Error("offline"); }, getReadme: async () => ({ content: "" }), listContents: async () => [] };
    const r = await new MarketResearcher(gh as any, () => {}, httpGet as any).research(["q"], "me");
    expect(r.web[0].title).toBe("say &quot;hi&quot;");
  });
});
