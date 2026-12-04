import { expect, test } from "bun:test";
import { join } from "node:path";
import { connection } from "../src/queue/schema.ts";
import { newStore, tmp } from "./helpers.ts";

// An event for a job that is still pending must only refresh its payload; a re-run is needed only when the job is already running.
test("event arriving while the job is pending refreshes payload without scheduling a redundant run", () => {
  const dir = tmp(), s = newStore(dir);
  const [id] = s.enqueue("kind", "key", { v: 1 });
  s.enqueue("kind", "key", { v: 2 });
  const row = connection(join(dir, "queue.db")).query("SELECT status, payload, reprocess_pending FROM jobs WHERE id=?").get(id) as any;
  expect(row.status).toBe("pending");
  expect(JSON.parse(row.payload)).toEqual({ v: 2 });
  expect(row.reprocess_pending).toBe(0);
});
