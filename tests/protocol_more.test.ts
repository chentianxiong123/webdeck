import { test } from "node:test";
import assert from "node:assert/strict";
import { ProtocolError } from "../src/errors.ts";
import { AgentJobSchema, extractAllFencedBlocks, parseAgentJob } from "../src/protocol.ts";

test("默认 scope 为空；strict 拒绝未知字段", () => {
  const job = AgentJobSchema.parse({ task: "只做这个" });
  assert.equal(job.scope, "");
  assert.equal(AgentJobSchema.safeParse({ task: "x", extra: 1 }).success, false);
  assert.equal(AgentJobSchema.safeParse({ scope: "x" }).success, false);
});

test("带引号与转义的 task/scope", () => {
  const text = '```agentjob\ntask = "找 \\"login\\" 函数"\nscope = "src/a.ts"\n```';
  const job = parseAgentJob(text)!;
  assert.equal(job.task, '找 "login" 函数');
  assert.equal(job.scope, "src/a.ts");
});

test("agentjob 标记即使只有 scope 也作为候选并按格式报错", () => {
  assert.throws(() => parseAgentJob("```agentjob\nscope = a.ts\n```"), ProtocolError);
});

test("CRLF 换行可解析", () => {
  const job = parseAgentJob("```agentjob\r\ntask = a\r\nscope = b\r\n```")!;
  assert.equal(job.task, "a");
  assert.equal(job.scope, "b");
});

test("extractAllFencedBlocks 未闭合不返回", () => {
  assert.equal(extractAllFencedBlocks("```agentjob\ntask = x").length, 0);
});
