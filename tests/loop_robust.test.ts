import { test } from "node:test";
import assert from "node:assert/strict";
import { WebDeckLoop } from "../src/loop.ts";
import type { ChatPage, Turn } from "../src/chatpage.ts";
import { StateStore } from "../src/state.ts";
import { ProtocolError, SessionLostError } from "../src/errors.ts";
import { mkTmp, cfgFor } from "./helpers.ts";

class ScriptedPage implements ChatPage {
  turns: Turn[];
  submitted: string[] = [];
  resumed: any[] = [];
  resumeError: Error | null = null;
  constructor(turns: Turn[] = []) { this.turns = turns; }
  async waitForTurn(_after?: string | null): Promise<Turn> {
    if (!this.turns.length) throw new Error("no more turns");
    return this.turns.shift()!;
  }
  async submit(text: string): Promise<void> { this.submitted.push(text); }
  async resume(session: any): Promise<void> {
    this.resumed.push(session);
    if (this.resumeError) throw this.resumeError;
  }
}

const valid = (task: string, key: string, cid = "cid-1"): Turn => ({
  key,
  text: `先说一句\n\n\`\`\`agentjob\ntask = ${task}\nscope = s\n\`\`\`\n`,
  cid,
});

test("同轮先错后对：先发格式提醒，纠正后正常执行", async () => {
  const dir = mkTmp();
  const page = new ScriptedPage([
    { key: "bad", text: "```agentjob\ntask = x\nextra = 1\n```", cid: "cid-1" },
    valid("纠正后的任务", "good"),
  ]);
  const cfg = cfgFor(dir);
  const loop = new WebDeckLoop({
    page, config: cfg, state: new StateStore(cfg.state_dir),
    execute: async (task) => `done:${task.task}`,
  });
  assert.equal(await loop.run(1), 1);
  assert.equal(page.submitted.length, 2);
  assert.match(page.submitted[0], /格式不对/);
  assert.ok(page.submitted[1].includes("done:纠正后的任务"));
});

test("执行器抛错也回灌明确失败文本，不炸循环", async () => {
  const dir = mkTmp();
  const page = new ScriptedPage([valid("会失败", "k1")]);
  const cfg = cfgFor(dir);
  const loop = new WebDeckLoop({
    page, config: cfg, state: new StateStore(cfg.state_dir),
    execute: async () => { throw new Error("worker crashed"); },
  });
  assert.equal(await loop.run(1), 1);
  assert.equal(page.submitted.length, 1);
  assert.ok(page.submitted[0].includes("失败: worker crashed"));
});

test("轮次间按配置执行冷却停顿", async () => {
  const dir = mkTmp();
  const page = new ScriptedPage([valid("a", "k1"), valid("b", "k2")]);
  const cfg = cfgFor(dir);
  cfg.scheduler.cooldown_min_s = 0.03;
  cfg.scheduler.cooldown_max_s = 0.03;
  const loop = new WebDeckLoop({
    page, config: cfg, state: new StateStore(cfg.state_dir),
    execute: async () => "ok",
  });
  const t0 = Date.now();
  assert.equal(await loop.run(2), 2);
  assert.ok(Date.now() - t0 >= 25, "应执行冷却停顿");
});

test("多个任务块触发格式提醒而不是执行", async () => {
  const dir = mkTmp();
  const page = new ScriptedPage([
    { key: "multi", text: "```agentjob\ntask = a\n```\n```agentjob\ntask = b\n```", cid: "cid-1" },
  ]);
  const cfg = cfgFor(dir);
  let called = 0;
  const loop = new WebDeckLoop({
    page, config: cfg, state: new StateStore(cfg.state_dir),
    execute: async () => { called += 1; return "x"; },
  });
  assert.equal(await loop.handleTurn(page.turns[0]), null);
  assert.equal(called, 0);
  assert.equal(page.submitted.length, 1);
  assert.match(page.submitted[0], /一次只允许一个任务块/);
});

test("续接 resume 失败直接向上抛，不继续发送", async () => {
  const dir = mkTmp();
  const page = new ScriptedPage([valid("a", "k1")]);
  page.resumeError = new SessionLostError("会话没了");
  const cfg = cfgFor(dir);
  const state = new StateStore(cfg.state_dir);
  state.bindConversation("cid-old", "", "t");
  state.touchConversation();
  const loop = new WebDeckLoop({ page, config: cfg, state, execute: async () => "ok" });
  await assert.rejects(() => loop.run(1), SessionLostError);
  assert.equal(page.submitted.length, 0);
});

test("每日计数跨 StateStore 实例持久化", () => {
  const dir = mkTmp();
  const s1 = new StateStore(dir);
  assert.equal(s1.getDailyRounds(), 0);
  s1.addDailyRound();
  s1.addDailyRound();
  const s2 = new StateStore(dir);
  assert.equal(s2.getDailyRounds(), 2);
  assert.equal(s2.addDailyRound(), 3);
});

test("任务指定未知 agent：回灌明确失败文本（不执行默认 agent）", async () => {
  const dir = mkTmp();
  const page = new ScriptedPage([{
    key: "k-agent",
    cid: "cid-1",
    text: "```agentjob\ntask = 查\nagent = ghost\n```",
  }]);
  const cfg = cfgFor(dir);
  cfg.agents = { coder: { ...cfg.agent, mode: "openai", model: "coder" } };
  const { AgentPool } = await import("../src/workers.ts");
  let defaultCalled = 0;
  const pool = new AgentPool(cfg, {
    default: { async chat() { defaultCalled += 1; return "d"; }, async close() {} },
    coder: { async chat() { return "c"; }, async close() {} },
  });
  const loop = new WebDeckLoop({ page, config: cfg, state: new StateStore(cfg.state_dir), execute: (t) => pool.run(t) });
  assert.equal(await loop.run(1), 1);
  assert.equal(defaultCalled, 0);
  assert.ok(page.submitted[0].includes("失败: 未知 agent: ghost"));
  assert.ok(page.submitted[0].startsWith("[webdeck-result] page= agent=ghost") || page.submitted[0].startsWith("[webdeck-result] agent=ghost"));
  await pool.close();
});

test("平台错误冷却：错误后冷却期内拒绝新任务，到期恢复", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  cfg.scheduler.platform_cooldown_s = 10;
  const { PlatformCooldowns } = await import("../src/cooldown.ts");
  let now = 1_000_000;
  const cooldowns = new PlatformCooldowns(() => now);
  const page = new ScriptedPage([valid("一", "k1"), valid("二", "k2"), valid("三", "k3")]);
  let calls = 0;
  const loop = new WebDeckLoop({
    page, config: cfg, state: new StateStore(cfg.state_dir), targetId: "p", platform: "plat", cooldowns,
    execute: async () => { calls += 1; throw new Error("platform boom"); },
  });
  // 执行器错误被 runTask 吞成失败文本，不触发平台冷却；这里用页面提交失败触发
  page.submit = async () => { throw new Error("submit boom"); };
  await assert.rejects(() => loop.handleTurn(page.turns.shift()!), /submit boom/);
  assert.equal(cooldowns.isCooling("plat"), true);
  await assert.rejects(() => loop.handleTurn(page.turns.shift()!), /冷却中/);
  assert.equal(calls, 1);
  now += 11_000;
  assert.equal(cooldowns.isCooling("plat"), false);
  page.submit = async (t: string) => { page.submitted.push(t); };
  const out = await loop.handleTurn(page.turns.shift()!);
  assert.ok(out);
});
