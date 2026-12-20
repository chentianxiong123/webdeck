import { test } from "node:test";
import assert from "node:assert/strict";
import { ProtocolError } from "../src/errors.ts";
import {
  CollectResultSchema,
  ResultItemSchema,
  RewriteResultSchema,
  parseAgentJob,
  extractFencedBlocks,
  renderAgentJobBlock,
  parseAgentResult,
} from "../src/protocol.ts";

function block(payload: any, lang = "agentjob"): string {
  return renderAgentJobBlock(payload, lang);
}

test("CRLF 与自定义 fence 名", () => {
  const text = renderAgentJobBlock({ id: "r1", jobs: [{ id: "t1", type: "collect" }] } as any, "task").replace(/\n/g, "\r\n");
  const job = parseAgentJob(text, "task");
  assert.equal(job?.id, "r1");
  assert.deepEqual(extractFencedBlocks(text, "task").length, 1);
});

test("默认值填充", () => {
  const job = parseAgentJob(block({ id: "r1", jobs: [{ id: "t1", type: "collect" }] }))!;
  const t = job.jobs[0];
  assert.equal(t.difficulty, "moderate");
  assert.equal(t.delegate, true);
  assert.equal(t.payload, "");
  assert.deepEqual(t.tools_needed, []);
  assert.deepEqual(t.depends_on, []);
  assert.equal(t.budget.max_tokens, null);
});

test("校验拒绝：重复 id / 自依赖 / 空任务 / 非法类型", () => {
  const raw = (jobs: string) => "```agentjob\nbegin subagent call c\nid = r\n" + jobs + "\nend subagent call\n```";
  assert.throws(() => parseAgentJob(raw("begin job a\ntype = collect\nend job\nbegin job a\ntype = rewrite\nend job")), ProtocolError);
  assert.throws(() => parseAgentJob(raw("begin job a\ntype = collect\ndepends_on = [a]\nend job")), ProtocolError);
  assert.throws(() => parseAgentJob(raw("")), ProtocolError);
  assert.throws(() => parseAgentJob(raw("begin job a\ntype = nope\nend job")), ProtocolError);
});

test("小模型结果 schema 严格校验与默认值", () => {
  const ok = CollectResultSchema.parse({ task_id: "t1", status: "not_found" });
  assert.equal(ok.found, false);
  assert.deepEqual(ok.quotes, []);
  assert.equal(ok.uncertain, false);
  assert.equal(CollectResultSchema.safeParse({ task_id: "t1", status: "found", extra: 1 }).success, false);
  assert.equal(CollectResultSchema.safeParse({ task_id: "t1", status: "bad" }).success, false);
  const rw = RewriteResultSchema.parse({ task_id: "t2", status: "uncertain" });
  assert.equal(rw.applied, false);
  assert.equal(rw.diff, "");
  const item = ResultItemSchema.parse({ task_id: "t1", status: "found" });
  assert.deepEqual(item.artifacts, []);
  assert.deepEqual(item.questions, []);
  assert.deepEqual(item.evidence, []);
});

test("extractFencedBlocks 多个/未闭合", () => {
  const text = "```x\na = 1\n```\n\n```x\nb = 2\n```";
  assert.equal(extractFencedBlocks(text, "x").length, 2);
  assert.equal(extractFencedBlocks("```x\nunclosed", "x").length, 0);
  assert.equal(extractFencedBlocks("```x\na = 1\n```", "y").length, 0);
});


test("子代理工具调用编号：tool/call_id 归一化与结果回显", async () => {
  const { jobCallId, renderResultMessage, AgentResultMessageSchema } = await import("../src/protocol.ts");
  const job = parseAgentJob(block({
    tool: "subagent",
    call_id: "call_ab12",
    id: "r1",
    jobs: [{ id: "t1", type: "collect", goal: "g", acceptance: "a" }],
  }))!;
  assert.equal(job.tool, "subagent");
  assert.equal(jobCallId(job), "call_ab12");
  const fallback = parseAgentJob(block({ id: "r2", jobs: [{ id: "t1", type: "collect" }] }))!;
  assert.equal(fallback.tool, "subagent");
  assert.equal(jobCallId(fallback), "r2");
  assert.throws(
    () => parseAgentJob("```agentjob\nbegin subagent call c\ntool = other\nid = r3\nbegin job t1\ntype = collect\nend job\nend subagent call\n```"),
    ProtocolError,
  );

  const msg = renderResultMessage("call_ab12", [{ task_id: "t1", status: "found", summary: "ok", artifacts: [], questions: [], evidence: [] }]);
  assert.ok(msg.startsWith("[webdeck-result] call_id=call_ab12 tool=subagent"));
  const data = parseAgentResult(msg)!;
  assert.equal(data.call_id, "call_ab12");
  assert.equal(data.tool, "subagent");
  assert.equal(data.results[0].task_id, "t1");
  assert.ok(!msg.includes("{\n"), "回灌不允许 JSON 对象格式");
});


test("禁止 JSON：agentjob / agentresult / 子代理输出块都不接受 JSON 对象", async () => {
  const { parseAgentResult } = await import("../src/protocol.ts");
  assert.throws(() => parseAgentJob('```agentjob\n{"tool":"subagent","id":"r1","jobs":[{"id":"t1","type":"collect"}]}\n```'), ProtocolError);
  assert.throws(
    () => parseAgentResult('```agentresult\n{"tool":"subagent","call_id":"c1","results":[]}\n```'),
    ProtocolError,
  );
  const rendered = renderAgentJobBlock({ id: "r1", jobs: [{ id: "t1", type: "collect" }] } as any);
  assert.ok(rendered.includes("begin subagent call"));
  assert.ok(!rendered.includes('"jobs"'));
});
