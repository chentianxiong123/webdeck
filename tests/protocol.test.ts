import { test } from "node:test";
import assert from "node:assert/strict";
import { ProtocolError } from "../src/errors.ts";
import {
  AgentJobSchema,
  extractAllFencedBlocks,
  parseAgentJob,
  renderAgentJobBlock,
  renderResultMessage,
} from "../src/protocol.ts";

function block(task = "找出 login", scope = "src/auth.ts"): string {
  const lines = [`task = ${task}`];
  if (scope) lines.push(`scope = ${scope}`);
  return "前言\n\n```agentjob\n" + lines.join("\n") + "\n```\n\n后记";
}

test("parseAgentJob 解析 task + scope（可混排在普通文字中）", () => {
  const job = parseAgentJob(block())!;
  assert.equal(job.task, "找出 login");
  assert.equal(job.scope, "src/auth.ts");
});

test("无任务块返回 null；普通代码块忽略", () => {
  assert.equal(parseAgentJob("普通回答，没有任务块"), null);
  assert.equal(parseAgentJob("```python\nprint(1)\n```"), null);
});

test("扫描所有块：无围栏语言标记但块内含 task/scope 也算候选", () => {
  const text = "说明\n```\ntask = 查文件\nscope = src/a.ts\n```";
  const job = parseAgentJob(text)!;
  assert.equal(job.task, "查文件");
});

test("多个任务块拒绝；格式错误明确抛 ProtocolError", () => {
  assert.throws(() => parseAgentJob(block() + "\n" + block("另一个")), ProtocolError);
  assert.throws(() => parseAgentJob("```agentjob\nscope = only-scope\n```"), ProtocolError);
  assert.throws(() => parseAgentJob("```agentjob\ntask = x\nextra = 1\n```"), ProtocolError);
  assert.throws(() => parseAgentJob("```agentjob\nnot a field\n```"), ProtocolError);
});

test("围栏必须闭合；空块忽略或报错", () => {
  assert.throws(() => parseAgentJob("```agentjob\ntask = x\n```\n```agentjob\ntask = y\n```"), ProtocolError);
  assert.equal(parseAgentJob("```agentjob\n```"), null);
});

test("renderAgentJobBlock 可往返；renderResultMessage 是原始文本围栏", () => {
  const job = AgentJobSchema.parse({ task: "改 A 为 B", scope: "a.ts" });
  const rendered = renderAgentJobBlock(job);
  assert.deepEqual(parseAgentJob(rendered), job);
  const msg = renderResultMessage("完成", "agentresult");
  assert.match(msg, /\[webdeck-result\]/);
  assert.match(msg, /```agentresult\n完成\n```/);
});

test("extractAllFencedBlocks 带语言与无语言块都提取", () => {
  const blocks = extractAllFencedBlocks("```agentjob\na\n```\n```\nb\n```\n```js\nc\n```");
  assert.deepEqual(blocks.map((b) => b.lang), ["agentjob", "", "js"]);
});

test("agent 字段：解析可选、渲染、未知字段仍拒绝；结果 header 带 page/agent", () => {
  const withAgent = renderAgentJobBlock({ task: "查", scope: "s", agent: "coder" });
  const job = parseAgentJob(withAgent)!;
  assert.equal(job.agent, "coder");
  assert.equal(parseAgentJob("```agentjob\ntask = x\n```")!.agent, "");
  assert.throws(() => parseAgentJob("```agentjob\ntask = x\nagent = \n```"), ProtocolError);
  const msg = renderResultMessage("ok", "agentresult", { page: "webA", agent: "coder" });
  assert.match(msg, /^\[webdeck-result\] page=webA agent=coder/);
  assert.match(renderResultMessage("ok"), /^\[webdeck-result\]\n/);
});
