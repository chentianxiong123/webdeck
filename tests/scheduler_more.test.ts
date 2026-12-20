import { test } from "node:test";
import assert from "node:assert/strict";
import { runTask, type TaskExecutor } from "../src/scheduler.ts";
import { defaultConfig } from "../src/config.ts";
import { mkTask } from "./helpers.ts";

test("runTask 把 task 原样传给执行器", async () => {
  let seen: any = null;
  const job = mkTask({ task: "查一下", scope: "src" });
  const execute: TaskExecutor = async (t) => { seen = t; return "ok"; };
  const out = await runTask(job, { config: defaultConfig().scheduler, execute });
  assert.equal(out, "ok");
  assert.deepEqual(seen, job);
});

test("runTask 执行器返回空字符串也算成功结果", async () => {
  const out = await runTask(mkTask(), { config: { ...defaultConfig().scheduler, max_retries: 0 }, execute: async () => "" });
  assert.equal(out, "");
});

test("重试耗尽后保留最后一次错误信息", async () => {
  let n = 0;
  const out = await runTask(mkTask(), {
    config: { ...defaultConfig().scheduler, max_retries: 2, timeout_s: 5 },
    execute: async () => { n += 1; throw new Error(`e${n}`); },
  });
  assert.equal(n, 3);
  assert.match(out, /失败: e3/);
});
