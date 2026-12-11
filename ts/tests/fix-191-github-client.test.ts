import { expect, test } from "bun:test";
import { GithubClient, GithubError } from "../src/github/client.ts";
import { httpTimeoutMs, performRequest } from "../src/github/client-request.ts";

// #191: timeout configurável/validado, retry com 504, log no commitFile e
// remoção do método morto fail-open.
test("httpTimeoutMs: default 60s, valida inteiro positivo", () => {
  expect(httpTimeoutMs({})).toBe(60_000);
  expect(httpTimeoutMs({ GITHUB_HTTP_TIMEOUT: "" })).toBe(60_000);
  expect(httpTimeoutMs({ GITHUB_HTTP_TIMEOUT: "5" })).toBe(5_000);
  expect(() => httpTimeoutMs({ GITHUB_HTTP_TIMEOUT: "abc" })).toThrow("must be a positive integer");
  expect(() => httpTimeoutMs({ GITHUB_HTTP_TIMEOUT: "0" })).toThrow("must be a positive integer");
  expect(() => httpTimeoutMs({ GITHUB_HTTP_TIMEOUT: "1.5" })).toThrow("must be a positive integer");
});

test("prHasNonBotCommits removido (morto e fail-open)", () => {
  const client = new GithubClient("t", null);
  expect((client as any).prHasNonBotCommits).toBeUndefined();
});

test("commitFile loga o erro e retorna false em GithubError (sem stdout espúrio)", async () => {
  const client = new GithubClient("t", null);
  (client as any).getContents = async () => { throw new GithubError(422, "Unprocessable Entity"); };
  const errors: string[] = [];
  const origError = console.error;
  const origLog = console.log;
  console.error = (...args: any[]) => { errors.push(args.join(" ")); };
  console.log = (...args: any[]) => { errors.push(args.join(" ")); };
  try {
    const pr: any = { base: { repo: { full_name: "a/b" } }, head: { sha: "x", ref: "main" }, number: 1 };
    expect(await client.commitFile(pr, "file.txt", "hello", "msg")).toBe(false);
  } finally {
    console.error = origError;
    console.log = origLog;
  }
  expect(errors.join("\n")).toContain("Error committing file file.txt");
  expect(errors.join("\n")).toContain("422");
});

test("performRequest retries idempotent 504 then succeeds", async () => {
  const origFetch = globalThis.fetch;
  const origSleep = (Bun as any).sleep;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return calls === 1
      ? new Response("gateway timeout", { status: 504 })
      : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as any;
  (Bun as any).sleep = async () => {};
  try {
    const out = await performRequest({ token: "t", baseUrl: "https://api.github.com", rateLimiter: null }, "GET", "/repos/a/b");
    expect(out).toEqual({ ok: true });
    expect(calls).toBe(2);
  } finally {
    globalThis.fetch = origFetch;
    (Bun as any).sleep = origSleep;
  }
});

test("performRequest does not retry POST on 504", async () => {
  const origFetch = globalThis.fetch;
  const origSleep = (Bun as any).sleep;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response("{}", { status: 504 }); }) as any;
  (Bun as any).sleep = async () => {};
  try {
    await expect(
      performRequest({ token: "t", baseUrl: "https://api.github.com", rateLimiter: null }, "POST", "/repos/a/b/issues", { title: "x" }),
    ).rejects.toThrow("504");
    expect(calls).toBe(1);
  } finally {
    globalThis.fetch = origFetch;
    (Bun as any).sleep = origSleep;
  }
});
