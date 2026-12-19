/** 驱动纯函数 / 假对象路径（不联网、不起子进程）。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import piDriver from "../src/drivers/pi.ts";
import claudeDriver from "../src/drivers/claude.ts";
import codexDriver from "../src/drivers/codex.ts";
import opencodeDriver, { extractLastAssistantText, extractText } from "../src/drivers/opencode.ts";
import dshDriver from "../src/drivers/dsh.ts";
import { sameModel, normalizeModel } from "../src/drivers/index.ts";
import { extractLastAssistantText as genericExtract } from "../src/drivers/index.ts";

test("Pi: history 返回 messages 切片且不改原数组；缺失会话 describeModel 为 null", async () => {
  const messages = [
    { role: "user", content: "q1" },
    { role: "assistant", content: "a1" },
    { role: "user", content: "q2" },
    { role: "assistant", content: "a2" },
  ];
  const h = await piDriver.history({ messages }, 2);
  assert.equal(h.length, 2);
  assert.equal(h[0].content, "q2");
  assert.equal(messages.length, 4);
  const m = await piDriver.describeModel({ messages: [], sessionFile: "/nonexistent/x.jsonl", __modelSource: "default" });
  assert.equal(m, null);
  assert.equal(piDriver.captureSessionId({ sessionId: "sid" }), "sid");
  assert.equal(piDriver.captureSessionId({ sessionFile: "/x/foo.jsonl" }), "foo");
  assert.equal(piDriver.captureSessionId({}), null);
});

test("Claude: history/describeModel 缺失安全；captureSessionId", async () => {
  const h = await claudeDriver.history({ sessionId: "nope" }, 5);
  assert.deepEqual(h, []);
  const m = await claudeDriver.describeModel({ sessionId: "nope" });
  assert.equal(m, null);
  assert.equal(claudeDriver.captureSessionId({ sessionId: "s1" }), "s1");
  // 显式 pin 模型
  const pin = await claudeDriver.describeModel({ sessionId: null, model: "m1" });
  assert.equal(pin.id, "m1");
  assert.equal(pin.source, "pin");
});

test("Codex: history/describeModel 缺失安全", async () => {
  assert.deepEqual(await codexDriver.history({ id: "nope" }, 5), []);
  const m = await codexDriver.describeModel({ id: "nope" });
  assert.equal(m, null);
  const live = await codexDriver.describeModel({ id: "t1", model: "m", __modelSource: "pin" });
  assert.equal(live.id, "m");
  assert.equal(live.source, "pin");
  assert.equal(codexDriver.captureSessionId({ threadId: "t1" }), "t1");
  assert.equal(codexDriver.captureSessionId({ id: "i1" }), "i1");
});

test("OpenCode: extract/describeModel/drive/dispose 假对象", async () => {
  assert.equal(extractText({ content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }), "a\nb");
  assert.equal(extractLastAssistantText({ data: [
    { type: "user", content: [] },
    { type: "assistant", content: [{ type: "text", text: "hi" }] },
  ] }), "hi");
  assert.equal(extractLastAssistantText({ data: [] }), "");

  let disposed = false;
  const calls: any[] = [];
  const handle = {
    sessionID: "s1",
    opencode: {
      sessions: {
        prompt: async (x: any) => { calls.push(["prompt", x]); },
        wait: async (x: any) => { calls.push(["wait", x]); },
        get: async () => ({ model: { id: "m1", providerID: "p1" } }),
      },
      experimental: { session: { wait: async (x: any) => { calls.push(["exp-wait", x]); } } },
      message: {
        list: async (x: any) => {
          calls.push(["list", x]);
          return { data: [{ type: "assistant", content: [{ type: "text", text: "answer" }] }] };
        },
      },
      close: async () => { disposed = true; },
    },
  };
  assert.equal(opencodeDriver.captureSessionId(handle), "s1");
  const reply = await opencodeDriver.drive(handle, "hello");
  assert.equal(reply, "answer");
  assert.ok(calls.some(([k]) => k === "prompt"));
  assert.ok(calls.some(([k]) => k === "exp-wait"));
  const m = await opencodeDriver.describeModel(handle);
  assert.equal(m.id, "m1");
  assert.equal(m.provider, "p1");
  assert.equal(m.source, "inherited");
  await opencodeDriver.dispose(handle);
  assert.equal(disposed, true);
});

test("DSH: drive 回退事件流、capture/dispose", async () => {
  let disposed = false;
  const harness = {
    run: async () => ({
      finalResponse: "",
      sessionId: "sess-1",
      events: [{ role: "assistant", content: [{ type: "text", text: "from-events" }] }],
    }),
    close: async () => { disposed = true; },
  };
  const reply = await dshDriver.drive(harness, "hi");
  assert.equal(reply, "from-events");
  assert.equal(dshDriver.captureSessionId(harness), "sess-1");
  await dshDriver.dispose(harness);
  assert.equal(disposed, true);
  const m = await dshDriver.describeModel({ __requestedModel: "m2", __modelSource: "pin" });
  assert.equal(m.id, "m2");
  assert.equal(m.source, "pin");
});

test("generic extract / sameModel", () => {
  assert.equal(genericExtract([{ role: "assistant", content: [{ type: "text", text: "x" }] }]), "x");
  const a = normalizeModel({ provider: "p", id: "m" });
  assert.equal(sameModel(a, normalizeModel({ provider: "p", id: "m" })), true);
  assert.equal(sameModel(a, normalizeModel({ provider: "q", id: "m" })), false);
});
