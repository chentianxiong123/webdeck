import { test } from "node:test";
import assert from "node:assert/strict";
import { ProtocolError } from "../src/errors.ts";
import { runJob, shouldDelegate, topoLayers } from "../src/scheduler.ts";
import type { SchedulerConfig } from "../src/config.ts";
import type { ResultItem, Task } from "../src/protocol.ts";
import { item, mkJob, mkTask } from "./helpers.ts";

const cfg = (over: Partial<SchedulerConfig> = {}): SchedulerConfig => ({
  max_concurrency: 2, max_rounds: 2, timeout_s: 1, max_retries: 0, ...over,
});

test("topo layers", () => {
  const layers = topoLayers([
    mkTask({ id: "a" }),
    mkTask({ id: "b", depends_on: ["a"] }),
    mkTask({ id: "c" }),
  ]);
  assert.deepEqual(layers[0].map((t) => t.id), ["a", "c"]);
  assert.deepEqual(layers[1].map((t) => t.id), ["b"]);
});

test("topo cycle raises", () => {
  assert.throws(
    () => topoLayers([
      mkTask({ id: "a", depends_on: ["b"] }),
      mkTask({ id: "b", depends_on: ["a"] }),
    ]),
    ProtocolError,
  );
});

test("shouldDelegate", () => {
  assert.equal(shouldDelegate(mkTask({ id: "a" })), true);
  assert.equal(shouldDelegate(mkTask({ id: "a", delegate: false })), false);
  assert.equal(shouldDelegate(mkTask({ id: "a", difficulty: "hard" })), false);
});

test("run job paths", async () => {
  const job = mkJob({
    id: "r1",
    jobs: [
      { id: "t1", type: "collect" },
      { id: "t2", type: "rewrite", difficulty: "hard" },
      { id: "t3", type: "collect", depends_on: ["t2"] },
      { id: "t4", type: "collect", depends_on: ["t1"] },
      { id: "t5", type: "collect", budget: { timeout_s: 0.05 } },
      { id: "t6", type: "collect" },
    ],
  });
  const seen: string[] = [];
  const results = await runJob(job, {
    config: cfg(),
    execute: async (task: Task, upstream: Record<string, ResultItem>) => {
      seen.push(task.id);
      if (task.id === "t1") return item("t1", "found", { summary: "ok" });
      if (task.id === "t4") {
        assert.ok("t1" in upstream);
        return item("t4", "found", { summary: "ok" });
      }
      if (task.id === "t5") await new Promise((r) => setTimeout(r, 1000));
      if (task.id === "t6") throw new Error("boom");
      return item(task.id, "ok");
    },
  });
  const byId = Object.fromEntries(results.map((r) => [r.task_id, r]));
  assert.deepEqual(results.map((r) => r.task_id), ["t1", "t2", "t3", "t4", "t5", "t6"]);
  assert.equal(byId["t2"].status, "deferred");
  assert.equal(byId["t3"].status, "blocked");
  assert.equal(byId["t4"].status, "found");
  assert.equal(byId["t5"].status, "timeout");
  assert.equal(byId["t6"].status, "error");
  assert.ok(byId["t6"].summary.includes("boom"));
  assert.ok(seen.includes("t5") && seen.includes("t6"));
});

test("executor task_id mismatch is error", async () => {
  const job = mkJob({ id: "r1", jobs: [{ id: "t1", type: "collect" }] });
  const results = await runJob(job, {
    config: cfg({ max_concurrency: 1 }),
    execute: async () => item("wrong", "found"),
  });
  assert.equal(results[0].status, "error");
  assert.ok(results[0].summary.includes("task_id"));
});

test("concurrency limit", async () => {
  const job = mkJob({ id: "r1", jobs: [0, 1, 2, 3].map((i) => ({ id: `t${i}`, type: "collect" })) });
  let active = 0;
  let peak = 0;
  await runJob(job, {
    config: cfg({ max_concurrency: 2 }),
    execute: async (task) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 20));
      active -= 1;
      return item(task.id, "found");
    },
  });
  assert.ok(peak <= 2);
});
