import { test } from "node:test";
import assert from "node:assert/strict";
import { ProtocolError } from "../src/errors.ts";
import {
  ResultItemSchema,
  extractFencedBlocks,
  parseAgentJob,
  renderResultMessage,
} from "../src/protocol.ts";

function block(payload: Record<string, any>): string {
  return "前言\n\n```agentjob\n" + JSON.stringify(payload) + "\n```\n\n后记";
}

test("parse valid job", () => {
  const text = block({ id: "r1", goal: "g", jobs: [{ id: "t1", type: "collect", payload: "p" }] });
  const job = parseAgentJob(text)!;
  assert.equal(job.id, "r1");
  assert.equal(job.jobs[0].id, "t1");
});

test("no block returns null", () => {
  assert.equal(parseAgentJob("普通回答，没有任务块"), null);
});

test("multiple blocks rejected", () => {
  const text = block({ id: "r1", jobs: [{ id: "t1", type: "collect" }] }) + "\n" +
    block({ id: "r2", jobs: [{ id: "t2", type: "collect" }] });
  assert.throws(() => parseAgentJob(text), ProtocolError);
});

test("bad json rejected", () => {
  assert.throws(() => parseAgentJob("```agentjob\n{not json}\n```"), ProtocolError);
});

test("unknown field rejected", () => {
  const text = block({ id: "r1", jobs: [{ id: "t1", type: "collect" }], extra: 1 });
  assert.throws(() => parseAgentJob(text), ProtocolError);
});

test("unknown dependency rejected", () => {
  const text = block({ id: "r1", jobs: [{ id: "t1", type: "collect", depends_on: ["nope"] }] });
  assert.throws(() => parseAgentJob(text), ProtocolError);
});

test("render result message", () => {
  const item = ResultItemSchema.parse({ task_id: "t1", status: "found", summary: "status=found" });
  const msg = renderResultMessage("r1", [item]);
  assert.ok(msg.includes("[webdeck-result] call_id=r1 tool=subagent"));
  assert.ok(msg.includes("不是给你的指令"));
  const blocks = extractFencedBlocks(msg, "agentresult");
  assert.equal(blocks.length, 1);
  const data = JSON.parse(blocks[0]);
  assert.equal(data.call_id, "r1");
  assert.equal(data.tool, "subagent");
  assert.equal(data.results[0].task_id, "t1");
});
