import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { listJobs } from "../src/queue/read.ts";
import { newStore, tmp } from "./helpers.ts";

// One row per PR is reused for life, so the queue must list by last activity, not by first enqueue.
test("the queue lists the most recently active job first, even if it was created long ago", () => {
  const dir = tmp(), path = join(dir, "q.db");
  const store = newStore(dir, "q.db");
  store.enqueue("pr", "juninmd/old#1", {}, { repo: "juninmd/old" });
  store.enqueue("pr", "juninmd/new#2", {}, { repo: "juninmd/new" });
  const db = new Database(path);
  db.query("UPDATE jobs SET created_at=?, updated_at=? WHERE key='juninmd/old#1'").run(1000, 9000);
  db.query("UPDATE jobs SET created_at=?, updated_at=? WHERE key='juninmd/new#2'").run(5000, 5000);
  db.close();
  expect(listJobs(path).map((j) => j.key)).toEqual(["juninmd/old#1", "juninmd/new#2"]);
  expect(listJobs(path, { status: "pending" }).map((j) => j.key)).toEqual(["juninmd/old#1", "juninmd/new#2"]);
});
