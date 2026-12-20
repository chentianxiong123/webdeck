import { test } from "node:test";
import assert from "node:assert/strict";
import { LocalModelClient, SubagentRunner, type WorkerClient } from "../src/subagent.ts";
import { SubagentError } from "../src/errors.ts";
import { mkTask, mkTmp } from "./helpers.ts";

test("buildUserPrompt 只带任务/范围，不约束输出格式", () => {
  const runner = new SubagentRunner({ chat: async () => "" } as WorkerClient, mkTmp());
  const prompt = runner.buildUserPrompt(mkTask({ task: "T", scope: "S" }));
  assert.equal(prompt, "任务: T\n范围: S");
  assert.ok(!prompt.includes("JSON"));
  assert.ok(!prompt.includes("格式"));
});

test("LocalModelClient 非 200 / 非法响应明确报错", async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response("oops", { status: 500 })) as any;
    const c = new LocalModelClient({ base_url: "http://local/v1", model: "m", api_key: "k", timeout_s: 5, temperature: 0 });
    await assert.rejects(() => c.chat("", "u"), SubagentError);
    globalThis.fetch = (async () => new Response('{"weird":1}', { status: 200 })) as any;
    await assert.rejects(() => c.chat("", "u"), SubagentError);
    globalThis.fetch = (async () => new Response('{"choices":[{"message":{"content":[{"text":"a"},{"text":"b"}]}}]}', { status: 200 })) as any;
    assert.equal(await c.chat("", "u"), "a\nb");
    await c.close();
  } finally {
    globalThis.fetch = orig;
  }
});

test("LocalModelClient 网络异常报 SubagentError", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error("net down"); }) as any;
  try {
    const c = new LocalModelClient({ base_url: "http://local/v1", model: "m", api_key: "", timeout_s: 1, temperature: 0 });
    await assert.rejects(() => c.chat("", "u"), SubagentError);
  } finally {
    globalThis.fetch = orig;
  }
});
