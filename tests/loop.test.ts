import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { WebDeckLoop } from "../src/loop.ts";
import type { ChatPage, Turn } from "../src/chatpage.ts";
import { StateStore } from "../src/state.ts";
import { ProtocolError, RateLimitError, SessionLostError } from "../src/errors.ts";
import { cfgFor, mkTmp } from "./helpers.ts";

class FakePage implements ChatPage {
  turns: Turn[];
  submitted: string[] = [];
  constructor(turns: Turn[] = []) { this.turns = turns; }
  async waitForTurn(_after?: string | null): Promise<Turn> {
    if (!this.turns.length) throw new Error("no more turns");
    return this.turns.shift()!;
  }
  async submit(text: string): Promise<void> { this.submitted.push(text); }
}

function turnWithBlock(task = "查文件", scope = "src/a.ts", key = "assistant:1:aaa"): Turn {
  return {
    key,
    text: `我先说一句\n\n\`\`\`agentjob\ntask = ${task}\nscope = ${scope}\n\`\`\`\n\n`,
    cid: "cid-1",
  };
}

test("handleTurn 扫描任务块 → 执行 → 回灌文本 → 去重", async () => {
  const dir = mkTmp();
  const page = new FakePage();
  const cfg = cfgFor(dir);
  const state = new StateStore(cfg.state_dir);
  const seen: any[] = [];
  const loop = new WebDeckLoop({
    page, config: cfg, state,
    execute: async (task) => { seen.push(task); return `结果:${task.task}`; },
  });
  const turn = turnWithBlock();
  const first = await loop.handleTurn(turn);
  assert.ok(first && first.includes("[webdeck-result]"));
  assert.ok(first && first.includes("```agentresult\n结果:查文件\n```"));
  assert.equal(page.submitted.length, 1);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].scope, "src/a.ts");
  const second = await loop.handleTurn(turn);
  assert.equal(second, null);
  assert.equal(page.submitted.length, 1);
  const audit = fs.readFileSync(path.join(cfg.state_dir, "audit.jsonl"), "utf8");
  assert.ok(audit.includes('"event":"duplicate_skipped"'));
  assert.ok(audit.includes('"event":"job_done"'));
});

test("普通聊天不触发；格式错发一次提醒", async () => {
  const dir = mkTmp();
  const page = new FakePage();
  const cfg = cfgFor(dir);
  const state = new StateStore(cfg.state_dir);
  const loop = new WebDeckLoop({ page, config: cfg, state, execute: async () => "ok" });
  const plain = await loop.handleTurn({ key: "k1", text: "普通聊天" });
  assert.equal(plain, null);
  assert.equal(page.submitted.length, 0);

  const bad = await loop.handleTurn({ key: "k2", text: "```agentjob\ntask = x\nextra = 1\n```" });
  assert.equal(bad, null);
  assert.equal(page.submitted.length, 1);
  assert.match(page.submitted[0], /格式不对/);
  assert.match(page.submitted[0], /```agentjob/);
  // 同一轮不重复提醒
  await loop.handleTurn({ key: "k2", text: "```agentjob\ntask = x\nextra = 1\n```" });
  assert.equal(page.submitted.length, 1);
});

test("格式错提醒达到上限后明确抛错停止", async () => {
  const dir = mkTmp();
  const page = new FakePage();
  const cfg = cfgFor(dir);
  const state = new StateStore(cfg.state_dir);
  const loop = new WebDeckLoop({ page, config: cfg, state, execute: async () => "ok" });
  for (let i = 0; i < 3; i += 1) {
    await loop.handleTurn({ key: `bad${i}`, text: "```agentjob\ntask = x\nextra = 1\n```" });
  }
  await assert.rejects(
    () => loop.handleTurn({ key: "bad3", text: "```agentjob\ntask = x\nextra = 1\n```" }),
    ProtocolError,
  );
  assert.equal(page.submitted.length, 3);
});

test("每日轮次上限明确抛 RateLimitError", async () => {
  const dir = mkTmp();
  const page = new FakePage();
  const cfg = cfgFor(dir);
  cfg.scheduler.max_rounds_per_day = 1;
  const state = new StateStore(cfg.state_dir);
  const loop = new WebDeckLoop({ page, config: cfg, state, execute: async () => "ok" });
  await loop.handleTurn(turnWithBlock("a", "x", "k1"));
  await assert.rejects(
    () => loop.handleTurn(turnWithBlock("b", "y", "k2")),
    RateLimitError,
  );
});
