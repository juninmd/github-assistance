import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";

// Minimal DOM and fetch mocks: static/js modules read document at import time and the repo has no DOM library.
class FakeEl {
  children: any[] = [];
  listeners: Record<string, Function[]> = {};
  dataset: Record<string, string> = {};
  style = { setProperty() {} };
  attrs: Record<string, string> = {};
  textContent = "";
  className = "";
  hidden = false;
  disabled = false;
  value = "";
  open = false;
  constructor(public tagName: string) {}
  setAttribute(key: string, value: string) { this.attrs[key] = String(value); }
  addEventListener(type: string, fn: Function) { (this.listeners[type] ??= []).push(fn); }
  append(...nodes: any[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: any[]) { this.children = [...nodes]; }
  remove() {}
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  get fullText(): string { return this.textContent + this.children.map((c) => (c instanceof FakeEl ? c.fullText : String(c))).join(""); }
}

const registry: Record<string, FakeEl> = {};
const byId = (id: string) => (registry[id] ??= new FakeEl("div"));
const realFetch = globalThis.fetch;
(globalThis as any).document = {
  baseURI: "http://localhost/static/",
  getElementById: byId,
  createElement: (tag: string) => new FakeEl(tag),
  createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  addEventListener() {},
  activeElement: null,
};
// static/js is untyped browser JS with no .d.ts; import at runtime and type the one export used here.
const { createJobs } = (await import(join(import.meta.dir, "../static/js/views/jobs.js"))) as {
  createJobs: (root: any) => { load: () => Promise<void> };
};

function findButton(root: FakeEl, label: string): FakeEl | undefined {
  const stack: any[] = [root];
  while (stack.length) {
    const node = stack.pop();
    if (node instanceof FakeEl) {
      if (node.tagName === "button" && node.textContent === label) return node;
      stack.push(...node.children);
    }
  }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let mode: "ok" | "fail" | "unauthorized" = "ok";
(globalThis as any).fetch = async (url: string | URL) => {
  if (mode === "ok") {
    return String(url).includes("/overview") ? json({ totals: {} }) : json({ jobs: [], total: 0 });
  }
  return mode === "unauthorized" ? json({ detail: "bad token" }, 401) : json({ detail: "boom" }, 500);
};
afterAll(() => { (globalThis as any).fetch = realFetch; });

async function clickNextWithUnhandled(root: FakeEl) {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    findButton(root, "Próxima")!.listeners.click[0]();
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  return unhandled;
}

test("jobs: a failed page load shows a toast and raises no unhandled rejection", async () => {
  const root = new FakeEl("main");
  const jobs = createJobs(root);
  mode = "ok";
  await jobs.load();
  mode = "fail";
  const unhandled = await clickNextWithUnhandled(root);
  expect(unhandled).toEqual([]);
  expect(byId("toasts").children.length).toBeGreaterThan(0);
});

test("jobs: a 401 on a paging click opens the token prompt instead of failing silently", async () => {
  const root = new FakeEl("main");
  const jobs = createJobs(root);
  mode = "ok";
  await jobs.load();
  mode = "unauthorized";
  const unhandled = await clickNextWithUnhandled(root);
  expect(unhandled).toEqual([]);
  expect(byId("auth-dialog").open).toBe(true);
});
