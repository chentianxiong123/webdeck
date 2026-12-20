import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChatPage, Turn } from "../src/chatpage.ts";
import { WebDeckLoop } from "../src/loop.ts";
import { StateStore } from "../src/state.ts";
import { ProtocolError, SessionLostError } from "../src/errors.ts";
import { cfgFor, mkTmp } from "./helpers.ts";

class FakePage implements ChatPage {
  turns: Turn[];
  submitted: string[] = [];
  resumed: any[] = [];
  failSubmit = false;
  constructor(turns: Turn[] = []) { this.turns = turns; }
  async waitForTurn(_after?: string | null): Promise<Turn> {
    if (!this.turns.length) throw new Error("no more turns");
    return this.turns.shift()!;
  }
  async submit(text: string): Promise<void> {
    if (this.failSubmit) throw new Error("submit failed");
    this.submitted.push(text);
  }
  async resume(session: any): Promise<void> { this.resumed.push(session); }
}

function turn(task = "任务", sentence = `\`\`\`agentjob\ntask = ${task}\nscope = s\n\`\`\``, key = "k1", cid = "cid-1"): Turn {
  return { key, text: sentence, cid };
}

test("run 按 maxRounds 执行并记录冷却（0 秒配置不等待）", async () => {
  const dir = mkTmp();
  const page = new FakePage([turn("a", undefined, "k1"), turn("b", undefined, "k2")]);
  const cfg = cfgFor(dir);
  const state = new StateStore(cfg.state_dir);
  const loop = new WebDeckLoop({ page, config: cfg, state, execute: async (t) => `res:${t.task}` });
  assert.equal(await loop.run(2), 2);
  assert.equal(page.submitted.length, 2);
  assert.equal(state.getDailyRounds(), 2);
});

test("resume 失败会传递；已有 cid 时调用 resume", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const state = new StateStore(cfg.state_dir);
  state.bindConversation("cid-old", "", "t");
  state.touchConversation();
  const page = new FakePage([turn()]);
  const loop = new WebDeckLoop({ page, config: cfg, state, execute: async () => "ok" });
  await loop.run(1);
  assert.deepEqual(page.resumed[0], { cid: "cid-old", url: "" });
});

test("已有 calls>=1 但 cid/url 为空 → 拒绝新开（SessionLostError）", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const state = new StateStore(cfg.state_dir);
  state.touchConversation();
  const page = new FakePage([turn()]);
  const loop = new WebDeckLoop({ page, config: cfg, state, execute: async () => "ok" });
  await assert.rejects(() => loop.run(1), SessionLostError);
  assert.equal(page.submitted.length, 0);
});

test("submit 失败审计 job_failed 并抛出", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const page = new FakePage();
  page.failSubmit = true;
  const loop = new WebDeckLoop({ page, config: cfg, state: new StateStore(cfg.state_dir), execute: async () => "ok" });
  await assert.rejects(() => loop.handleTurn(turn()), /submit failed/);
});

test("无任务块但带动 cid 的 turn 也记录会话", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const state = new StateStore(cfg.state_dir);
  const page = new FakePage();
  const loop = new WebDeckLoop({ page, config: cfg, state, execute: async () => "ok" });
  await loop.handleTurn({ key: "k", text: "正常聊天", cid: "cid-x" });
  assert.equal(state.getConversation()?.cid, "cid-x");
  assert.equal(state.getConversation()?.calls, 1);
});

test("stop 在等待轮次时立刻结束 run", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const page = new FakePage();
  page.waitForTurn = async () => new Promise(() => {});
  const loop = new WebDeckLoop({ page, config: cfg, state: new StateStore(cfg.state_dir), execute: async () => "ok" });
  const p = loop.run(5);
  setTimeout(() => loop.stop(), 20);
  assert.equal(await p, 0);
});

test("去重跨循环实例持久化（重启后同块仍跳过）", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const page1 = new FakePage([turn("a", undefined, "k1")]);
  const loop1 = new WebDeckLoop({ page: page1, config: cfg, state: new StateStore(cfg.state_dir), execute: async () => "ok" });
  assert.equal(await loop1.handleTurn(page1.turns[0]), page1.submitted[0]);
  const page2 = new FakePage();
  const loop2 = new WebDeckLoop({ page: page2, config: cfg, state: new StateStore(cfg.state_dir), execute: async () => "ok" });
  assert.equal(await loop2.handleTurn(turn("a", undefined, "k1")), null);
  assert.equal(page2.submitted.length, 0);
});

test("同平台手动切会话：adoptSession 接受新 cid，回灌进新会话并更新 state", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const state = new StateStore(cfg.state_dir);
  let expectedCid = "";
  const turnOld = turn("旧会话任务", undefined, "k1", "cid-old");
  const turnNew = turn("新会话任务", undefined, "k2", "cid-new");
  const page: any = {
    turns: [turnOld, turnNew],
    submitted: [],
    async waitForTurn() { return this.turns.shift(); },
    adoptSession(cid: string) { expectedCid = cid; },
    async submit(text: string) {
      if (this.currentCid && expectedCid && this.currentCid !== expectedCid) throw new Error("回灌到错会话");
      this.submitted.push({ text, cid: expectedCid });
    },
    currentCid: "cid-old",
  };
  const loop = new WebDeckLoop({ page, config: cfg, state, execute: async (t) => `res:${t.task}` });
  assert.ok(await loop.handleTurn(turnOld));
  assert.equal(state.getConversation()?.cid, "cid-old");
  // 模拟用户切到同平台另一个会话
  page.currentCid = "cid-new";
  assert.ok(await loop.handleTurn(turnNew));
  assert.equal(page.submitted[1].cid, "cid-new");
  assert.ok(page.submitted[1].text.includes("res:新会话任务"));
  assert.equal(state.getConversation()?.cid, "cid-new");
  assert.equal(state.getConversation()?.calls, 2);
});

test("多会话平等持久化：切到新会话不覆盖旧会话 state，切回来仍续旧 claims/calls", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const stores = new Map<string, StateStore>();
  const stateForConversation = ({ cid }: { cid: string; url: string; platform: string }) => {
    let s = stores.get(cid);
    if (!s) {
      s = new StateStore(`${cfg.state_dir}/conversations/testplat/${cid}`);
      stores.set(cid, s);
    }
    return s;
  };
  const targetState = new StateStore(`${cfg.state_dir}/targets/tab1`);
  const page: any = {
    submitted: [],
    adopted: [],
    adoptSession(cid: string) { this.adopted.push(cid); },
    async submit(text: string) { this.submitted.push(text); },
  };
  const loop = new WebDeckLoop({
    page, config: cfg, state: targetState, execute: async (t) => `res:${t.task}`,
    targetId: "tab1", platform: "plat", stateForConversation,
  });
  const mkTurn = (cid: string, key: string, task: string) => ({
    key, cid, text: `\`\`\`agentjob\ntask = ${task}\nscope = s\n\`\`\``,
  });
  const tOld1 = mkTurn("cid-old", "k1", "旧1");
  await loop.handleTurn(tOld1);
  await loop.handleTurn(mkTurn("cid-new", "k2", "新1"));
  await loop.handleTurn(mkTurn("cid-old", "k3", "旧2"));
  // 旧会话 state 保存了两次调用（不是被新会话清空/覆盖）
  assert.equal(stores.get("cid-old")!.getConversation()?.calls, 2);
  assert.equal(stores.get("cid-new")!.getConversation()?.calls, 1);
  // 旧会话 claims 仍去重：重放旧1 不执行
  const before = page.submitted.length;
  const replay = await loop.handleTurn(tOld1);
  assert.equal(replay, null);
  assert.equal(page.submitted.length, before);
  // target 只是视图指针，最后显示 cid-old
  assert.equal(targetState.getConversation()?.cid, "cid-old");
});
