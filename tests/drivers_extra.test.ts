import { test } from "node:test";
import assert from "node:assert/strict";
import piDriver, { renderPiProvider } from "../src/drivers/pi.ts";
import claudeDriver, { renderClaudeProviderEnv } from "../src/drivers/claude.ts";
import codexDriver, { renderCodexProvider } from "../src/drivers/codex.ts";
import opencodeDriver, { extractText, renderOpenCodeProvider } from "../src/drivers/opencode.ts";
import dshDriver from "../src/drivers/dsh.ts";
import { normalizeModel, sameModel } from "../src/drivers/index.ts";

test("Pi drive: 忙时自动带 streamingBehavior:'followUp'", async () => {
  const prompts: Array<{ text: string; opts: any }> = [];
  const session = {
    isStreaming: true,
    messages: [],
    async prompt(text: string, opts: any) {
      prompts.push({ text, opts });
      session.messages.push({ role: "assistant", content: "reply" });
      return "reply";
    },
  };
  const reply = await piDriver.drive(session, "hello");
  assert.equal(reply, "reply");
  assert.equal(prompts[0].opts.streamingBehavior, "followUp");
});

test("Pi captureSessionId / renderProvider 边界", () => {
  assert.equal(piDriver.captureSessionId({ sessionId: "sid" }), "sid");
  assert.equal(piDriver.captureSessionId({ sessionFile: "/a/b.jsonl" }), "b");
  assert.equal(piDriver.captureSessionId({}), null);
  assert.deepEqual(renderPiProvider({}), {});
  assert.deepEqual(renderPiProvider({ api: "openai-completions", apiKey: "k", headers: { H: "1" }, model: "m" }), {
    apiKey: "k", api: "openai-completions", headers: { H: "1" }, models: [{ id: "m", name: "m" }],
  });
});

test("Claude captureSessionId / render env headers", () => {
  assert.equal(claudeDriver.captureSessionId({ sessionId: "s1" }), "s1");
  assert.equal(claudeDriver.captureSessionId({}), null);
  assert.deepEqual(renderClaudeProviderEnv({ headers: { A: "1", B: "2" } }), {
    ANTHROPIC_CUSTOM_HEADERS: "A: 1,B: 2",
  });
  assert.deepEqual(renderClaudeProviderEnv({}), {});
});

test("Codex renderCodexProvider 边界", () => {
  assert.deepEqual(renderCodexProvider({}), []);
  assert.deepEqual(renderCodexProvider({ provider: "p" }), []);
  const lines = renderCodexProvider({ provider: "p", baseUrl: "http://x", headers: { H: "1" } });
  assert.ok(lines.some((l: string) => l.includes("http_headers")));
  assert.ok(!lines.some((l: string) => l.includes("experimental_bearer_token")));
});

test("OpenCode history 失败返回空、describeModel 回退 pin", async () => {
  const handle = {
    sessionID: "s1",
    opencode: {
      sessions: { get: async () => { throw new Error("gone"); } },
      message: { list: async () => { throw new Error("gone"); } },
      close: async () => undefined,
    },
    __requestedModel: "m-req",
    __modelSource: "pin",
  };
  assert.deepEqual(await opencodeDriver.history(handle, 5), []);
  const m = await opencodeDriver.describeModel(handle);
  assert.equal(m.id, "m-req");
  assert.equal(m.source, "pin");
  assert.equal(extractText(null), "");
  assert.equal(extractText({ content: [{ type: "image" }] }), "");
  assert.equal(renderOpenCodeProvider({ provider: "p", api: "anthropic-messages" }).provider["p"].npm, "@ai-sdk/anthropic");
});

test("DSH history / describeModel 默认与 dispose 容错", async () => {
  const harness: any = { __lastEvents: [1, 2, 3], __requestedModel: "m", __modelSource: "pin", close: async () => undefined };
  assert.deepEqual(await dshDriver.history(harness, 2), [2, 3]);
  assert.deepEqual(await dshDriver.history(harness, 0), [1, 2, 3]);
  const m = await dshDriver.describeModel(harness);
  assert.equal(m.id, "m");
  assert.equal(m.source, "pin");
  await dshDriver.dispose({});
});

test("normalizeModel / sameModel 空值", () => {
  assert.equal(normalizeModel(null), null);
  assert.equal(normalizeModel({ modelId: "x" }).id, "x");
  assert.equal(sameModel(null, null), false);
  assert.equal(sameModel({ provider: "", id: "x", source: "default" }, { provider: "p", id: "x", source: "pin" }), true);
});
