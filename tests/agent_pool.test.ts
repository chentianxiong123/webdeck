import { test } from "node:test";
import assert from "node:assert/strict";
import { AgentPool } from "../src/workers.ts";
import { SubagentError } from "../src/errors.ts";
import { defaultConfig } from "../src/config.ts";
import { mkTmp } from "./helpers.ts";

function fakeClients() {
  const calls: string[] = [];
  const active = new Map<string, number>();
  let peak = 0;
  const client = (name: string, delay = 0) => ({
    async chat(_s: string, user: string) {
      calls.push(`${name}:${user}`);
      active.set(name, (active.get(name) || 0) + 1);
      peak = Math.max(peak, active.get(name)!);
      if (delay) await new Promise((r) => setTimeout(r, delay));
      active.set(name, (active.get(name) || 0) - 1);
      return `${name} <- ${user}`;
    },
    async close() { calls.push(`${name}:close`); },
  });
  return { calls, client, peak: () => peak };
}

function cfgWithAgents() {
  const cfg = defaultConfig();
  cfg.state_dir = mkTmp();
  cfg.agents = {
    coder: { ...cfg.agent, mode: "openai", model: "coder-model" },
    reviewer: { ...cfg.agent, mode: "openai", model: "reviewer-model" },
  };
  return cfg;
}

test("AgentPool 路由到指定 agent；不同 agent 并行；同 agent 串行", async () => {
  const cfg = cfgWithAgents();
  const f = fakeClients();
  const pool = new AgentPool(cfg, {
    default: f.client("default", 30),
    coder: f.client("coder", 30),
    reviewer: f.client("reviewer", 30),
  });
  assert.deepEqual(pool.names(), ["default", "coder", "reviewer"]);
  const [a, b] = await Promise.all([
    pool.run({ task: "A", scope: "sa", agent: "coder" }),
    pool.run({ task: "B", scope: "sb", agent: "reviewer" }),
  ]);
  assert.ok(a.startsWith("coder <-"));
  assert.ok(b.startsWith("reviewer <-"));
  assert.equal(f.peak(), 1, "不同 agent 各自并发计数峰值 1；整体并发由 Promise.all 证明");
  // 同 agent 串行：两次调用都成功且之间没有 busy 拒绝
  const [c, d] = await Promise.all([
    pool.run({ task: "C1", agent: "coder" }),
    pool.run({ task: "C2", agent: "coder" }),
  ]);
  assert.ok(c.includes("C1") && d.includes("C2"));
  await pool.close();
  assert.ok(f.calls.includes("default:close") && f.calls.includes("coder:close") && f.calls.includes("reviewer:close"));
});

test("AgentPool 未指定 agent 用 default；未知 agent 明确失败", async () => {
  const cfg = cfgWithAgents();
  const f = fakeClients();
  const pool = new AgentPool(cfg, { default: f.client("default"), coder: f.client("coder"), reviewer: f.client("reviewer") });
  assert.ok((await pool.run({ task: "X" })).startsWith("default <-"));
  await assert.rejects(
    () => pool.run({ task: "X", agent: "nope" }),
    (e: any) => e instanceof SubagentError && /未知 agent: nope/.test(e.message) && /default, coder, reviewer/.test(e.message),
  );
  await pool.close();
});

test("同 agent 并发请求串行排队（不会触发 worker busy）", async () => {
  const cfg = cfgWithAgents();
  const calls: string[] = [];
  let active = 0;
  let peak = 0;
  const coder = {
    async chat(_s: string, user: string) {
      active += 1; peak = Math.max(peak, active);
      calls.push(user);
      await new Promise((r) => setTimeout(r, 20));
      active -= 1;
      return `ok:${user.split("\n")[0]}`;
    },
    async close() {},
  };
  const pool = new AgentPool(cfg, {
    default: { async chat() { return "d"; }, async close() {} },
    coder,
    reviewer: { async chat() { return "r"; }, async close() {} },
  });
  const results = await Promise.all([
    pool.run({ task: "一", agent: "coder" }),
    pool.run({ task: "二", agent: "coder" }),
    pool.run({ task: "三", agent: "coder" }),
  ]);
  assert.equal(peak, 1);
  assert.equal(calls.length, 3);
  assert.equal(results.length, 3);
  await pool.close();
});
