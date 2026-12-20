/** 子代理「明确可收敛任务」契约 + 多子代理并行/聚合测试。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { SubagentError } from "../src/errors.ts";
import { COLLECT_SYSTEM, REWRITE_SYSTEM, SubagentRunner, type ChatClient } from "../src/subagent.ts";
import { runJob } from "../src/scheduler.ts";
import { item, mkJob, mkTask, mkTmp } from "./helpers.ts";

class CountingClient implements ChatClient {
  calls = 0;
  async chat(): Promise<Record<string, any>> {
    this.calls += 1;
    return { task_id: "t1", status: "not_found" };
  }
}

test("缺少 goal / acceptance 的模糊任务直接拒绝，不调用模型", async () => {
  const dir = mkTmp();
  const client = new CountingClient();
  const runner = new SubagentRunner(client, dir);
  await assert.rejects(
    () => runner.execute(mkTask({ id: "t1", goal: "", acceptance: "a" }), {}),
    /契约不完整/,
  );
  await assert.rejects(
    () => runner.execute(mkTask({ id: "t1", goal: "g", acceptance: "  " }), {}),
    /契约不完整/,
  );
  assert.equal(client.calls, 0);
  await assert.rejects(() => runner.execute(mkTask({ id: "t1", type: "rewrite", goal: "", acceptance: "" }), {}), SubagentError);
});

test("子代理提示词包含明确任务/验收/收敛约束", () => {
  for (const sys of [COLLECT_SYSTEM, REWRITE_SYSTEM]) {
    assert.ok(sys.includes("不是决策者"));
    assert.ok(sys.includes("不扩大范围"));
    assert.ok(sys.includes("不是 JSON"));
    assert.ok(sys.includes("禁止输出 { }"));
    assert.ok(sys.includes("最多输出一次结果"));
  }
  const dir = mkTmp();
  const runner = new SubagentRunner(new CountingClient(), dir);
  const prompt = runner.buildUserPrompt(
    mkTask({
      id: "t1",
      goal: "找出鉴权入口",
      acceptance: "返回 1 条逐字引文或 not_found",
      payload: "P",
      instruction: "I",
      tools_needed: ["grep"],
      budget: { timeout_s: 12, max_tokens: 500 },
    }),
    {},
  );
  assert.ok(prompt.includes("goal: 找出鉴权入口"));
  assert.ok(prompt.includes("acceptance: 返回 1 条逐字引文或 not_found"));
  assert.ok(prompt.includes("tools_needed: grep"));
  assert.ok(prompt.includes("timeout_s=12"));
  assert.ok(prompt.includes("max_tokens=500"));
  assert.ok(prompt.includes("只处理本任务"));
  assert.ok(prompt.includes("不提出下一步"));
});

test("多子代理扇出：独立任务真正并行且按 job 顺序聚合", async () => {
  const job = mkJob({
    id: "r",
    jobs: [0, 1, 2, 3].map((i) => ({ id: `t${i}`, type: "collect" })),
  });
  let active = 0;
  let peak = 0;
  const started: string[] = [];
  const res = await runJob(job, {
    config: { max_concurrency: 2, max_rounds: 3, timeout_s: 5, max_retries: 0 },
    execute: async (task) => {
      active += 1;
      peak = Math.max(peak, active);
      started.push(task.id);
      await new Promise((r) => setTimeout(r, 20));
      active -= 1;
      return item(task.id, "found", { summary: `done-${task.id}` });
    },
  });
  assert.equal(peak, 2, "max_concurrency=2 应真的同时跑 2 个子代理");
  assert.deepEqual(res.map((r) => r.task_id), ["t0", "t1", "t2", "t3"]);
  assert.deepEqual(res.map((r) => r.summary), ["done-t0", "done-t1", "done-t2", "done-t3"]);
  assert.equal(new Set(started).size, 4, "每个子任务独立执行一次");
});

test("多子代理：单个失败不拖垮兄弟；依赖它的下游 blocked", async () => {
  const job = mkJob({
    id: "r",
    jobs: [
      { id: "ok1", type: "collect" },
      { id: "bad", type: "collect" },
      { id: "ok2", type: "collect" },
      { id: "after_bad", type: "collect", depends_on: ["bad"] },
      { id: "after_ok", type: "collect", depends_on: ["ok1"] },
    ],
  });
  const res = await runJob(job, {
    config: { max_concurrency: 3, max_rounds: 3, timeout_s: 5, max_retries: 0 },
    execute: async (task) => {
      if (task.id === "bad") throw new Error("subagent crashed");
      return item(task.id, "found", { summary: task.id });
    },
  });
  const byId = Object.fromEntries(res.map((r) => [r.task_id, r]));
  assert.equal(byId.ok1.status, "found");
  assert.equal(byId.ok2.status, "found");
  assert.equal(byId.bad.status, "error");
  assert.equal(byId.after_bad.status, "blocked");
  assert.equal(byId.after_ok.status, "found");
});
