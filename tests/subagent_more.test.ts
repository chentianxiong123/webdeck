import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SubagentError } from "../src/errors.ts";
import { LocalModelClient, SubagentRunner, parseModelJson, type ChatJsonClient } from "../src/subagent.ts";
import { item, mkTask, mkTmp } from "./helpers.ts";

class FakeClient implements ChatJsonClient {
  data: any;
  lastOpts: any = null;
  constructor(data: any) { this.data = data; }
  async chatJson(_s: string, _u: string, opts: any = {}): Promise<Record<string, any>> {
    this.lastOpts = opts;
    if (this.data instanceof Error) throw this.data;
    return this.data;
  }
}

test("buildUserPrompt 包含任务/上游事实/工具", () => {
  const dir = mkTmp();
  const runner = new SubagentRunner(new FakeClient({}), dir);
  const task = mkTask({ id: "t1", payload: "PAYLOAD", instruction: "DO THIS", tools_needed: ["grep", "read"] });
  const upstream = { t0: item("t0", "found", { summary: "up", evidence: [{ loc: "a.txt:1", text: "quote" }] }) };
  const prompt = runner.buildUserPrompt(task, upstream);
  assert.ok(prompt.includes("task_id: t1"));
  assert.ok(prompt.includes("PAYLOAD"));
  assert.ok(prompt.includes("DO THIS"));
  assert.ok(prompt.includes("tools_needed: grep, read"));
  assert.ok(prompt.includes("上游事实结果"));
  assert.ok(prompt.includes("quote"));
});

test("maxTokens 透传", async () => {
  const dir = mkTmp();
  const client = new FakeClient({ task_id: "t1", status: "not_found" });
  const runner = new SubagentRunner(client, dir);
  await runner.execute(mkTask({ id: "t1", budget: { max_tokens: 123 } }), {});
  assert.equal(client.lastOpts.maxTokens, 123);
});

test("collect not_found / task_id mismatch", async () => {
  const dir = mkTmp();
  const runner = new SubagentRunner(new FakeClient({ task_id: "t1", status: "not_found" }), dir);
  const res = await runner.execute(mkTask({ id: "t1" }), {});
  assert.equal(res.status, "not_found");
  assert.equal(res.summary, "status=not_found");
  const bad = new SubagentRunner(new FakeClient({ task_id: "other", status: "not_found" }), dir);
  await assert.rejects(() => bad.execute(mkTask({ id: "t1" }), {}), SubagentError);
});

test("rewrite applied=false 使用 unchanged_reason；task_id mismatch", async () => {
  const dir = mkTmp();
  const ok = new SubagentRunner(new FakeClient({ task_id: "t2", status: "uncertain", applied: false, unchanged_reason: "ambiguous" }), dir);
  const res = await ok.execute(mkTask({ id: "t2", type: "rewrite" }), {});
  assert.equal(res.status, "uncertain");
  assert.equal(res.summary, "ambiguous");
  const bad = new SubagentRunner(new FakeClient({ task_id: "x", status: "uncertain", applied: false, unchanged_reason: "" }), dir);
  await assert.rejects(() => bad.execute(mkTask({ id: "t2", type: "rewrite" }), {}), SubagentError);
});

test("parseModelJson 严格拒绝非法/数组/夹带文本", () => {
  assert.deepEqual(parseModelJson("```json\n{\"a\":1}\n```"), { a: 1 });
  assert.throws(() => parseModelJson("not json"), SubagentError);
  assert.throws(() => parseModelJson("[1,2]"), SubagentError);
  assert.throws(() => parseModelJson("prefix {\"a\":1}"), SubagentError);
});

test("LocalModelClient 非 200 / 非法响应", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response("oops", { status: 500 })) as any;
    const c = new LocalModelClient({ base_url: "http://local/v1", model: "m", api_key: "k", timeout_s: 5, temperature: 0 });
    await assert.rejects(() => c.chatJson("s", "u"), SubagentError);
    globalThis.fetch = (async () => new Response("{\"weird\":1}", { status: 200 })) as any;
    await assert.rejects(() => c.chatJson("s", "u"), SubagentError);
    await c.close();
  } finally {
    globalThis.fetch = orig;
  }
});
