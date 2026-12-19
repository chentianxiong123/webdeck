import { test } from "node:test";
import assert from "node:assert/strict";
import type { SchedulerConfig } from "../src/config.ts";
import type { ResultItem } from "../src/protocol.ts";
import { runJob } from "../src/scheduler.ts";
import { item, mkJob, mkTask } from "./helpers.ts";

const cfg = (over: Partial<SchedulerConfig> = {}): SchedulerConfig => ({
  max_concurrency: 2, max_rounds: 2, timeout_s: 1, max_retries: 0, ...over,
});

test("重试：首次失败第二次成功（任务级 max_retries 覆盖）", async () => {
  let calls = 0;
  const job = mkJob({ id: "r", jobs: [{ id: "t1", type: "collect", budget: { max_retries: 1 } }] });
  const res = await runJob(job, {
    config: cfg(),
    execute: async () => {
      calls += 1;
      if (calls === 1) throw new Error("transient");
      return item("t1", "found");
    },
  });
  assert.equal(calls, 2);
  assert.equal(res[0].status, "found");
});

test("任务级时间预算覆盖默认", async () => {
  const job = mkJob({ id: "r", jobs: [{ id: "t1", type: "collect", budget: { timeout_s: 0.02 } }] });
  const res = await runJob(job, {
    config: cfg({ timeout_s: 10 }),
    execute: async () => {
      await new Promise((r) => setTimeout(r, 200));
      return item("t1", "found");
    },
  });
  assert.equal(res[0].status, "timeout");
});

test("上游只注入直接依赖；deferred 阻断下游链", async () => {
  const job = mkJob({
    id: "r",
    jobs: [
      { id: "a", type: "collect" },
      { id: "b", type: "collect", depends_on: ["a"] },
      { id: "c", type: "collect", depends_on: ["b"] },
      { id: "d", type: "collect", delegate: false },
      { id: "e", type: "collect", depends_on: ["d"] },
    ],
  });
  const seenUpstream: Record<string, string[]> = {};
  const res = await runJob(job, {
    config: cfg(),
    execute: async (task, upstream) => {
      seenUpstream[task.id] = Object.keys(upstream);
      return item(task.id, "found");
    },
  });
  assert.deepEqual(seenUpstream["b"], ["a"]);
  assert.deepEqual(seenUpstream["c"], ["b"]);
  const byId = Object.fromEntries(res.map((r) => [r.task_id, r]));
  assert.equal(byId["d"].status, "deferred");
  assert.equal(byId["e"].status, "blocked");
});

test("多结果乱序返回仍按 job 顺序归位", async () => {
  const job = mkJob({ id: "r", jobs: [0, 1, 2].map((i) => ({ id: `t${i}`, type: "collect" })) });
  const res = await runJob(job, {
    config: cfg({ max_concurrency: 3 }),
    execute: async (task) => {
      const delays: Record<string, number> = { t0: 30, t1: 10, t2: 1 };
      await new Promise((r) => setTimeout(r, delays[task.id]));
      return item(task.id, "found", { summary: task.id });
    },
  });
  assert.deepEqual(res.map((r) => r.task_id), ["t0", "t1", "t2"]);
  assert.equal(res[0].summary, "t0");
});

test("全部 deferred 时返回占位且不调执行器", async () => {
  let called = 0;
  const job = mkJob({ id: "r", jobs: [{ id: "t1", type: "collect", difficulty: "hard" }] });
  const res = await runJob(job, {
    config: cfg(),
    execute: async (): Promise<ResultItem> => {
      called += 1;
      return item("t1", "found");
    },
  });
  assert.equal(called, 0);
  assert.equal(res[0].status, "deferred");
});
