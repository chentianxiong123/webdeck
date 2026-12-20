import { test } from "node:test";
import assert from "node:assert/strict";
import { runTask } from "../src/scheduler.ts";
import { defaultConfig } from "../src/config.ts";
import { mkTask } from "./helpers.ts";

const cfg = (over: Record<string, any> = {}) => ({ ...defaultConfig().scheduler, ...over });

test("runTask 成功返回执行结果", async () => {
  const out = await runTask(mkTask({ task: "a" }), {
    config: cfg(),
    execute: async (job) => `done:${job.task}`,
  });
  assert.equal(out, "done:a");
});

test("runTask 失败重试后返回明确失败文本", async () => {
  let calls = 0;
  const out = await runTask(mkTask({ task: "a" }), {
    config: cfg({ max_retries: 1 }),
    execute: async () => { calls += 1; throw new Error("boom"); },
  });
  assert.equal(calls, 2);
  assert.match(out, /^失败: boom/);
});

test("runTask 超时返回失败文本", async () => {
  const out = await runTask(mkTask({ task: "a" }), {
    config: cfg({ timeout_s: 0.02, max_retries: 0 }),
    execute: async () => { await new Promise((r) => setTimeout(r, 200)); return "late"; },
  });
  assert.match(out, /超时/);
});
