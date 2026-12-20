import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChatPage, Turn } from "../src/chatpage.ts";
import { MultiLoopRunner } from "../src/multi_loop.ts";
import { WebDeckError } from "../src/errors.ts";
import { cfgFor, mkTmp } from "./helpers.ts";

class ScriptedPage implements ChatPage {
  turns: Turn[];
  submitted: string[] = [];
  resumed: any[] = [];
  constructor(turns: Turn[] = []) { this.turns = turns; }
  async waitForTurn(_after?: string | null): Promise<Turn> {
    if (!this.turns.length) throw new Error("no more turns");
    return this.turns.shift()!;
  }
  async submit(text: string): Promise<void> { this.submitted.push(text); }
  async resume(s: any): Promise<void> { this.resumed.push(s); }
}

function turn(task: string, key: string, cid: string): Turn {
  return { key, cid, text: `说明\n\n\`\`\`agentjob\ntask = ${task}\nscope = s\n\`\`\`\n` };
}

test("多 web chat 目标：独立 state/续接/回灌目标 header", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const a = new ScriptedPage([turn("页面A任务", "ka", "cid-a")]);
  const b = new ScriptedPage([turn("页面B任务", "kb", "cid-b")]);
  const runner = new MultiLoopRunner({
    targets: [{ id: "webA", chat: a }, { id: "webB", chat: b }],
    config: cfg,
    execute: async (task) => `结果:${task.task}`,
  });
  assert.deepEqual(runner.targetIds(), ["webA", "webB"]);
  const rounds = await runner.run(1);
  assert.deepEqual(rounds, { webA: 1, webB: 1 });
  assert.equal(a.submitted.length, 1);
  assert.equal(b.submitted.length, 1);
  assert.ok(a.submitted[0].startsWith("[webdeck-result] page=webA agent=default"));
  assert.ok(b.submitted[0].startsWith("[webdeck-result] page=webB agent=default"));
  assert.ok(a.submitted[0].includes("结果:页面A任务"));
  assert.ok(b.submitted[0].includes("结果:页面B任务"));
  assert.ok(a.submitted[0].includes("agent=default"));
  // 独立 conversation 文件
  const sa = runner.status().find((x) => x.id === "webA")!;
  const sb = runner.status().find((x) => x.id === "webB")!;
  assert.equal(sa.cid, "cid-a");
  assert.equal(sb.cid, "cid-b");
});

test("显式 handleTurn 只能回灌到目标页面", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const a = new ScriptedPage();
  const b = new ScriptedPage();
  const runner = new MultiLoopRunner({
    targets: [{ id: "a", chat: a }, { id: "b", chat: b }],
    config: cfg,
    execute: async (t) => t.task,
  });
  const msg = await runner.handleTurn("a", turn("A", "k1", "cid-a"));
  assert.ok(msg && msg.includes("page=a"));
  assert.equal(a.submitted.length, 1);
  assert.equal(b.submitted.length, 0);
  await assert.rejects(() => runner.handleTurn("nope", turn("X", "k", "c")), WebDeckError);
});

test("多目标续接按各自 state 恢复，互不串", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const a = new ScriptedPage();
  const b = new ScriptedPage();
  // 先创建 runner 写入各自 conversation
  const r1 = new MultiLoopRunner({ targets: [{ id: "a", chat: a }, { id: "b", chat: b }], config: cfg, execute: async () => "x" });
  await r1.handleTurn("a", { key: "n1", cid: "cid-a", text: "普通聊天" });
  await r1.handleTurn("b", { key: "n2", cid: "cid-b", text: "普通聊天" });
  const a2 = new ScriptedPage([turn("A2", "ka", "cid-a")]);
  const b2 = new ScriptedPage([turn("B2", "kb", "cid-b")]);
  const r2 = new MultiLoopRunner({ targets: [{ id: "a", chat: a2 }, { id: "b", chat: b2 }], config: cfg, execute: async (t) => t.task });
  await r2.run(1);
  assert.deepEqual(a2.resumed[0], { cid: "cid-a", url: "" });
  assert.deepEqual(b2.resumed[0], { cid: "cid-b", url: "" });
});

test("一个目标失败：停止其他目标并抛明确错误", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const a = new ScriptedPage([turn("A", "ka", "cid-a")]);
  const b = new ScriptedPage();
  const runner = new MultiLoopRunner({
    targets: [{ id: "a", chat: a }, { id: "b", chat: b }],
    config: cfg,
    execute: async (t) => t.task,
  });
  b.waitForTurn = async () => { throw new Error("b broken"); };
  await assert.rejects(() => runner.run(1), /多目标执行失败.*b: b broken/);
});

test("target id 重复/空目标明确拒绝", () => {
  const cfg = cfgFor(mkTmp());
  assert.throws(() => new MultiLoopRunner({ targets: [], config: cfg, execute: async () => "x" }), WebDeckError);
  const p = new ScriptedPage();
  assert.throws(() => new MultiLoopRunner({ targets: [{ id: "a", chat: p }, { id: "a", chat: p }], config: cfg, execute: async () => "x" }), /重复/);
});

test("同平台多 tab 串行执行，跨平台并行", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const a = new ScriptedPage([turn("p1-A", "ka", "cid-a")]);
  const b = new ScriptedPage([turn("p1-B", "kb", "cid-b")]);
  const c = new ScriptedPage([turn("p2-C", "kc", "cid-c")]);
  const active = new Map<string, number>();
  const peak = new Map<string, number>();
  let globalActive = 0;
  let globalPeak = 0;
  const runner = new MultiLoopRunner({
    targets: [
      { id: "same#1", platform: "plat1", chat: a },
      { id: "same#2", platform: "plat1", chat: b },
      { id: "other", platform: "plat2", chat: c },
    ],
    config: cfg,
    execute: async (task) => {
      const plat = task.task.endsWith("C") ? "plat2" : "plat1";
      active.set(plat, (active.get(plat) || 0) + 1);
      peak.set(plat, Math.max(peak.get(plat) || 0, active.get(plat)!));
      globalActive += 1;
      globalPeak = Math.max(globalPeak, globalActive);
      await new Promise((r) => setTimeout(r, 40));
      active.set(plat, (active.get(plat) || 0) - 1);
      globalActive -= 1;
      return task.task;
    },
  });
  await runner.run(1);
  assert.equal(peak.get("plat1"), 1, "同平台两个 tab 必须串行");
  assert.equal(peak.get("plat2"), 1);
  assert.equal(globalPeak, 2, "跨平台应并行");
  assert.equal(a.submitted.length, 1);
  assert.equal(b.submitted.length, 1);
  assert.equal(c.submitted.length, 1);
  assert.ok(a.submitted[0].includes("page=same#1"));
  assert.ok(b.submitted[0].includes("page=same#2"));
});

test("同平台公平 FIFO 调度：按进入平台队列的先后执行", async () => {
  const { KeyedMutex } = await import("../src/targets.ts");
  const lock = new KeyedMutex();
  const order: string[] = [];
  const job = (name: string, delay: number) => lock.run("plat", async () => {
    order.push(`${name}:start`);
    await new Promise((r) => setTimeout(r, delay));
    order.push(`${name}:end`);
  });
  await Promise.all([job("a", 30), job("b", 10), job("c", 5)]);
  assert.deepEqual(order, ["a:start", "a:end", "b:start", "b:end", "c:start", "c:end"]);
});

test("平台锁覆盖整轮：必须等回灌后页面回复生成完（waitIdle）才放锁给同平台另一 tab", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const events: string[] = [];
  const makePage = (name: string, task: string) => ({
    submitted: [] as string[],
    async waitForTurn() { return turn(task, `k-${name}`, `cid-${name}`); },
    async submit(text: string) { events.push(`${name}:submit`); this.submitted.push(text); },
    async waitIdle() {
      events.push(`${name}:reply-wait-start`);
      await new Promise((r) => setTimeout(r, 40));
      events.push(`${name}:reply-done`);
    },
  });
  const pa = makePage("a", "A任务");
  const pb = makePage("b", "B任务");
  const runner = new MultiLoopRunner({
    targets: [
      { id: "same#1", platform: "plat", chat: pa as any },
      { id: "same#2", platform: "plat", chat: pb as any },
    ],
    config: cfg,
    execute: async (task) => { events.push(`exec:${task.task}`); return `res:${task.task}`; },
  });
  await runner.run(1);
  // 同一平台整轮互斥：a 的 reply-done 必须早于 b 的 exec
  const aDone = events.indexOf("a:reply-done");
  const bExec = events.indexOf("exec:B任务");
  assert.ok(aDone >= 0 && bExec > aDone, `a 整轮未结束就跑了 b: ${events.join(" -> ")}`);
  assert.equal(pa.submitted.length, 1);
  assert.equal(pb.submitted.length, 1);
});
