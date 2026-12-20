import { test } from "node:test";
import assert from "node:assert/strict";
import { SubagentRunner, type WorkerClient } from "../src/subagent.ts";
import { mkTask, mkTmp } from "./helpers.ts";

class CountingClient implements WorkerClient {
  calls = 0;
  async chat(): Promise<string> { this.calls += 1; return "结果"; }
}

test("任务不强制 goal/acceptance（极简 task/scope 即可）", async () => {
  const client = new CountingClient();
  const runner = new SubagentRunner(client, mkTmp());
  const out = await runner.execute(mkTask({ task: "做一件事", scope: "" }));
  assert.equal(out, "结果");
  assert.equal(client.calls, 1);
});

test("返回文本原样 trim 后输出", async () => {
  const runner = new SubagentRunner({ chat: async () => "  line1\nline2  " }, mkTmp());
  assert.equal(await runner.execute(mkTask()), "line1\nline2");
});
