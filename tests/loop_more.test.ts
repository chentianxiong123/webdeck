import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ChatPage, Turn } from "../src/chatpage.ts";
import { defaultConfig } from "../src/config.ts";
import { WebDeckLoop } from "../src/loop.ts";
import { StateStore } from "../src/state.ts";
import { item, mkTmp } from "./helpers.ts";
import { renderAgentJobBlock } from "../src/protocol.ts";

class FakePage implements ChatPage {
  turns: Turn[];
  submitted: string[] = [];
  failSubmit = false;
  constructor(turns: Turn[] = []) { this.turns = turns; }
  async waitForTurn(): Promise<Turn> {
    if (!this.turns.length) throw new Error("no more turns");
    return this.turns.shift()!;
  }
  async submit(text: string): Promise<void> {
    if (this.failSubmit) throw new Error("submit failed");
    this.submitted.push(text);
  }
}

function cfgFor(dir: string, over: Record<string, any> = {}) {
  const cfg = defaultConfig();
  cfg.workspace = dir;
  cfg.state_dir = path.join(dir, "state");
  cfg.scheduler = { max_concurrency: 1, max_rounds: 3, timeout_s: 1, max_retries: 0 };
  Object.assign(cfg, over);
  return cfg;
}

function jobTurn(block: any, key = "k1", fence = "agentjob"): Turn {
  return { key, text: `回答\n\n${renderAgentJobBlock(block, fence)}` };
}

test("submit 失败：审计 job_failed 并抛出", async () => {
  const dir = mkTmp();
  const page = new FakePage();
  page.failSubmit = true;
  const cfg = cfgFor(dir);
  const state = new StateStore(cfg.state_dir);
  const loop = new WebDeckLoop({ page, config: cfg, state, execute: async (t) => item(t.id, "found") });
  await assert.rejects(() => loop.handleTurn(jobTurn({ id: "r1", jobs: [{ id: "t1", type: "collect" }] })), /submit failed/);
  const audit = fs.readFileSync(path.join(cfg.state_dir, "audit.jsonl"), "utf8");
  assert.ok(audit.includes('"event":"job_failed"'));
});

test("去重持久化：新建 StateStore 仍跳过同一块", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  const page = new FakePage();
  const turn = jobTurn({ id: "r1", jobs: [{ id: "t1", type: "collect" }] });
  const loop1 = new WebDeckLoop({
    page, config: cfg, state: new StateStore(cfg.state_dir),
    execute: async (t) => item(t.id, "found"),
  });
  assert.ok(await loop1.handleTurn(turn));
  const loop2 = new WebDeckLoop({
    page, config: cfg, state: new StateStore(cfg.state_dir),
    execute: async (t) => item(t.id, "found"),
  });
  assert.equal(await loop2.handleTurn(turn), null);
  assert.equal(page.submitted.length, 1);
});

test("自定义 fence + 多轮 run", async () => {
  const dir = mkTmp();
  const t1 = jobTurn({ id: "r1", jobs: [{ id: "t1", type: "collect" }] }, "k1", "task");
  const t2 = jobTurn({ id: "r2", jobs: [{ id: "t2", type: "collect" }] }, "k2", "task");
  const page = new FakePage([t1, t2]);
  const cfg = cfgFor(dir, { fence_job: "task", fence_result: "res" });
  const state = new StateStore(cfg.state_dir);
  const loop = new WebDeckLoop({ page, config: cfg, state, execute: async (t) => item(t.id, "found") });
  assert.equal(await loop.run(2), 2);
  assert.equal(page.submitted.length, 2);
  assert.ok(page.submitted[0].includes("```res"));
});
