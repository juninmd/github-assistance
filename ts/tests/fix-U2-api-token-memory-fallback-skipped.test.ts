import { expect, test, afterEach } from "bun:test";
// @ts-expect-error browser module ships without a .d.ts; the test only exercises token.
import { token } from "../static/js/api.js";

const realSessionStorage = (globalThis as any).sessionStorage;
afterEach(() => {
  (globalThis as any).sessionStorage = realSessionStorage;
  token.clear();
});

test("token.get() falls back to the in-memory copy when storage writes fail", () => {
  // Storage reads work but writes throw (private mode / quota): the token must still be usable.
  (globalThis as any).sessionStorage = {
    getItem: () => null,
    setItem: () => { throw new Error("Quota"); },
    removeItem() {},
  };
  token.set("abc123");
  expect(token.get()).toBe("abc123");
});
