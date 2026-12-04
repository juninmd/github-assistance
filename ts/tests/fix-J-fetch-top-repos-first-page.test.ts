import { expect, test } from "bun:test";
import { listUserRepos } from "../scripts/repo-listing.ts";

const page = (n: number, start: number) => Array.from({ length: n }, (_, i) => ({ full_name: `u/r${start + i}` }));

test("lists repos across all pages so --top can rank repos beyond the first 100", async () => {
  const first = "https://api.github.com/users/u/repos?per_page=100&page=2";
  const calls: string[] = [];
  const get = async (url: string) => {
    calls.push(url);
    if (url === first) return { body: page(1, 100), link: null };
    return { body: page(100, 0), link: `<${first}>; rel="next"` };
  };
  const repos = await listUserRepos("u", get);
  expect(repos?.length).toBe(101);
  expect(calls).toContain(first);
  expect(repos?.[100]?.full_name).toBe("u/r100");
});

test("an unexpected first response is reported as null, not an empty list", async () => {
  const get = async () => ({ body: { message: "Not Found" }, link: null });
  expect(await listUserRepos("u", get)).toBeNull();
});

test("a user with no repos yields an empty list", async () => {
  const get = async () => ({ body: [], link: null });
  expect(await listUserRepos("u", get)).toEqual([]);
});
