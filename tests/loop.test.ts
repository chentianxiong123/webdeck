import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { WebDeckLoop } from "../src/loop.ts";
import type { ChatPage, Turn } from "../src/chatpage.ts";
import { defaultConfig } from "../src/config.ts";
import { StateStore } from "../src/state.ts";
import { item, mkTmp } from "./helpers.ts";
import { renderAgentJobBlock } from "../src/protocol.ts";

class FakePage implements ChatPage {
  turns: Turn[];
  submitted: string[] = [];
  constructor(turns: Turn[] = []) { this.turns = turns; }
  async waitForTurn(): Promise<Turn> {
    if (!this.turns.length) throw new Error("no more turns");
    return this.turns.shift()!;
  }
  async submit(text: string): Promise<void> { this.submitted.push(text); }
}

function jobTurn(block: Record<string, any>, prefix = "我想让你查一下"): Turn {
  const content = `好的，${prefix}\n\n${renderAgentJobBlock(block as any)}\n\n后记`;
  return { key: "assistant:1:abc", text: content };
}

function testConfig(dir: string) {
  const cfg = defaultConfig();
  cfg.workspace = dir;
  cfg.state_dir = path.join(dir, "state");
  cfg.scheduler = { max_concurrency: 1, max_rounds: 2, timeout_s: 1, max_retries: 0 };
  return cfg;
}

test("handle turn and dedupe", async () => {
  const dir = mkTmp();
  const page = new FakePage();
  const cfg = testConfig(dir);
  const state = new StateStore(cfg.state_dir);
  const calls: string[] = [];
  const loop = new WebDeckLoop({
    page, config: cfg, state,
    execute: async (task) => {
      calls.push(task.id);
      return item(task.id, "found", { summary: "status=found" });
    },
  });
  const turn = jobTurn({ id: "r1", jobs: [{ id: "t1", type: "collect", payload: "p" }] });
  const first = await loop.handleTurn(turn);
  assert.ok(first && first.includes("[webdeck-result] call_id=r1 tool=subagent"));
  assert.equal(page.submitted.length, 1);
  assert.deepEqual(calls, ["t1"]);
  const second = await loop.handleTurn(turn);
  assert.equal(second, null);
  assert.equal(page.submitted.length, 1);
  const audit = fs.readFileSync(path.join(cfg.state_dir, "audit.jsonl"), "utf8");
  assert.ok(audit.includes('"event":"duplicate_skipped"'));
  assert.ok(audit.includes('"event":"job_done"'));
});

test("handle turn no block", async () => {
  const dir = mkTmp();
  const page = new FakePage();
  const cfg = testConfig(dir);
  const state = new StateStore(cfg.state_dir);
  const loop = new WebDeckLoop({
    page, config: cfg, state,
    execute: async () => { throw new Error("不应执行"); },
  });
  assert.equal(await loop.handleTurn({ key: "k", text: "普通回答" }), null);
  assert.deepEqual(page.submitted, []);
});

test("handle turn bad block logged", async () => {
  const dir = mkTmp();
  const page = new FakePage();
  const cfg = testConfig(dir);
  const state = new StateStore(cfg.state_dir);
  const loop = new WebDeckLoop({
    page, config: cfg, state,
    execute: async () => { throw new Error("不应执行"); },
  });
  assert.equal(await loop.handleTurn({ key: "k", text: "```agentjob\nbad block\n```" }), null);
  const audit = fs.readFileSync(path.join(cfg.state_dir, "audit.jsonl"), "utf8");
  assert.ok(audit.includes('"event":"protocol_error"'));
});

test("run one round", async () => {
  const dir = mkTmp();
  const page = new FakePage([jobTurn({ id: "r1", jobs: [{ id: "t1", type: "collect" }] })]);
  const cfg = testConfig(dir);
  const state = new StateStore(cfg.state_dir);
  const loop = new WebDeckLoop({
    page, config: cfg, state,
    execute: async (task) => item(task.id, "found"),
  });
  assert.equal(await loop.run(1), 1);
  assert.equal(page.submitted.length, 1);
});
