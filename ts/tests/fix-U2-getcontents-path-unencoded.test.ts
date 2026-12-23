import { afterEach, expect, test } from "bun:test";
import { GithubClient } from "../src/github/client.ts";

// '#' and '?' in a file name must stay part of the path; unencoded they truncate the URL and drop the ref.
const realFetch = globalThis.fetch;
let urls: string[] = [];
function stubFetch(body: unknown) {
  urls = [];
  globalThis.fetch = (async (u: any) => { urls.push(String(u)); return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }); }) as any;
}
afterEach(() => { globalThis.fetch = realFetch; });

test("getContents encodes special characters in the path and keeps the ref", async () => {
  stubFetch({ type: "file", path: "docs/a#b.md", sha: "s", content: Buffer.from("x").toString("base64"), encoding: "base64" });
  await new GithubClient("tok", null).getContents("o/r", "docs/a#b.md", "abc");
  const u = new URL(urls[0]);
  expect(u.pathname).toBe("/repos/o/r/contents/docs/a%23b.md");
  expect(u.searchParams.get("ref")).toBe("abc");
});

test("pathExists encodes special characters in the path", async () => {
  stubFetch({ type: "file" });
  await new GithubClient("tok", null).pathExists("o/r", "docs/what?.md");
  expect(new URL(urls[0]).pathname).toBe("/repos/o/r/contents/docs/what%3F.md");
});

test("listContents keeps slashes between segments while encoding each one", async () => {
  stubFetch([]);
  await new GithubClient("tok", null).listContents("o/r", "src/a b#c");
  expect(new URL(urls[0]).pathname).toBe("/repos/o/r/contents/src/a%20b%23c");
});

test("updateFile encodes special characters so the write hits the same file that was read", async () => {
  const seen: { url: string; method: string }[] = [];
  globalThis.fetch = (async (u: any, init: any) => { seen.push({ url: String(u), method: init?.method ?? "GET" }); return new Response("{}", { status: 200, headers: { "content-type": "application/json" } }); }) as any;
  await new GithubClient("tok", null).updateFile("o/r", "docs/a#b c.md", "msg", "body", "sha1", "main");
  expect(seen[0].method).toBe("PUT");
  expect(new URL(seen[0].url).pathname).toBe("/repos/o/r/contents/docs/a%23b%20c.md");
});
