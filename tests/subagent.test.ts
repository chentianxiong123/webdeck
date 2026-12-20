import { test } from "node:test";
import assert from "node:assert/strict";
import { LocalModelClient, SubagentRunner, type WorkerClient } from "../src/subagent.ts";
import { SubagentError } from "../src/errors.ts";
import { mkTask, mkTmp } from "./helpers.ts";

class FakeClient implements WorkerClient {
  calls: Array<{ system: string; user: string }> = [];
  reply: string;
  constructor(reply = "结果文本") { this.reply = reply; }
  async chat(system: string, user: string): Promise<string> {
    this.calls.push({ system, user });
    return this.reply;
  }
}

test("SubagentRunner 零系统提示词，只发任务/范围，返回原始文本", async () => {
  const client = new FakeClient("找到位置：a.ts:10");
  const runner = new SubagentRunner(client, mkTmp());
  const out = await runner.execute(mkTask({ task: "找出 login", scope: "a.ts" }));
  assert.equal(out, "找到位置：a.ts:10");
  assert.equal(client.calls.length, 1);
  assert.equal(client.calls[0].system, "");
  assert.match(client.calls[0].user, /任务: 找出 login/);
  assert.match(client.calls[0].user, /范围: a\.ts/);
});

test("空结果明确抛 SubagentError", async () => {
  const runner = new SubagentRunner(new FakeClient("   "), mkTmp());
  await assert.rejects(() => runner.execute(mkTask()), SubagentError);
});

test("无 scope 时只发任务行", async () => {
  const client = new FakeClient("ok");
  const runner = new SubagentRunner(client, mkTmp());
  await runner.execute(mkTask({ task: "仅任务", scope: "" }));
  assert.equal(client.calls[0].user, "任务: 仅任务");
});

test("LocalModelClient 解析 OpenAI 兼容响应文本", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{"choices":[{"message":{"content":"你好"}}]}', { status: 200 })) as any;
  try {
    const c = new LocalModelClient({ base_url: "http://local/v1", model: "m", api_key: "", timeout_s: 5, temperature: 0 });
    assert.equal(await c.chat("", "u"), "你好");
    await c.close();
  } finally {
    globalThis.fetch = orig;
  }
});
