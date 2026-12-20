import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SubagentError, VerificationError } from "../src/errors.ts";
import { LocalModelClient, SubagentRunner, parseModelOutput, type ChatClient } from "../src/subagent.ts";
import { mkTask, mkTmp } from "./helpers.ts";

class FakeClient implements ChatClient {
  data: Record<string, any>;
  constructor(data: Record<string, any>) { this.data = data; }
  async chat(): Promise<Record<string, any>> { return this.data; }
}

test("collect runner verifies quote", async () => {
  const dir = mkTmp();
  fs.writeFileSync(path.join(dir, "a.txt"), "hello\nworld\n");
  const data = { task_id: "t1", status: "found", found: true, quotes: [{ loc: "a.txt:1", text: "world" }], uncertain: false };
  const runner = new SubagentRunner(new FakeClient(data), dir);
  const res = await runner.execute(mkTask({ id: "t1", type: "collect", payload: "p" }), {});
  assert.equal(res.status, "found");
  assert.equal(res.evidence[0].loc, "a.txt:2");
});

test("collect bad quote raises", async () => {
  const dir = mkTmp();
  fs.writeFileSync(path.join(dir, "a.txt"), "hello\n");
  const data = { task_id: "t1", status: "found", found: true, quotes: [{ loc: "a.txt:1", text: "NOT THERE" }], uncertain: false };
  const runner = new SubagentRunner(new FakeClient(data), dir);
  await assert.rejects(() => runner.execute(mkTask({ id: "t1", type: "collect" }), {}), VerificationError);
});

test("collect extra field rejected", async () => {
  const dir = mkTmp();
  const data = { task_id: "t1", status: "not_found", found: false, quotes: [], uncertain: false, advice: "do x" };
  const runner = new SubagentRunner(new FakeClient(data), dir);
  await assert.rejects(() => runner.execute(mkTask({ id: "t1", type: "collect" }), {}), SubagentError);
});

test("rewrite runner", async () => {
  const dir = mkTmp();
  fs.writeFileSync(path.join(dir, "a.txt"), "hi\n");
  const diff = "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-hi\n+bye\n";
  const data = { task_id: "t2", status: "ok", applied: true, diff, unchanged_reason: "" };
  const runner = new SubagentRunner(new FakeClient(data), dir);
  const res = await runner.execute(mkTask({ id: "t2", type: "rewrite" }), {});
  assert.equal(res.status, "ok");
  assert.equal(res.summary, "applied");
  assert.deepEqual(res.artifacts, ["a.txt"]);
});

test("local model client parses self-defined line output", async () => {
  const content = "```\nbegin subagent output t1\ntype = collect\nstatus = not_found\nfound = false\nuncertain = false\nend subagent output\n```";
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('{"choices":[{"message":{"content":' + JSON.stringify(content) + '}}]}', { status: 200 })) as any;
  try {
    const client = new LocalModelClient({ base_url: "http://local/v1", model: "m", api_key: "", timeout_s: 10, temperature: 0 });
    const data = await client.chat("s", "u");
    assert.equal(data.task_id, "t1");
    assert.equal(data.status, "not_found");
  } finally {
    globalThis.fetch = origFetch;
  }
  assert.throws(() => parseModelOutput('{"a":1}'), /禁止 JSON/);
});
