/** 移植自 webmcp-coder：SessionTaskQueue / IdleEvictionTracker / prompt-builder / helpers 测试。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { IdleEvictionTracker, SessionTaskQueue } from "../src/web/session_pool.ts";
import { buildSessionTitle, buildSubagentPrompt } from "../src/web/prompt_builder.ts";
import {
  extractToolChangesFromLogs,
  formatSubagentResultSummary,
  formatZodIssues,
  hasPersistedBrowserProfile,
} from "../src/web/helpers.ts";
import { mkTmp } from "./helpers.ts";

test("SessionTaskQueue: 同 sessionId 严格 FIFO 串行", async () => {
  const q = new SessionTaskQueue();
  const order: string[] = [];
  let active = 0;
  let peak = 0;
  const task = (name: string, ms: number) => async () => {
    active += 1;
    peak = Math.max(peak, active);
    order.push(`${name}:start`);
    await new Promise((r) => setTimeout(r, ms));
    order.push(`${name}:end`);
    active -= 1;
    return name;
  };
  const p1 = q.enqueue("s1", task("a", 20));
  const p2 = q.enqueue("s1", task("b", 5));
  assert.equal(q.getPendingCount("s1"), 2);
  assert.equal(q.isSessionBusy("s1"), true);
  assert.equal(q.getTotalPendingCount(), 2);
  assert.deepEqual(q.getActiveSessionIds(), ["s1"]);
  const results = await Promise.all([p1, p2]);
  assert.deepEqual(results, ["a", "b"]);
  assert.equal(peak, 1);
  assert.deepEqual(order, ["a:start", "a:end", "b:start", "b:end"]);
  await new Promise((r) => setImmediate(r));
  assert.equal(q.getPendingCount("s1"), 0);
  assert.equal(q.isSessionBusy("s1"), false);
});

test("SessionTaskQueue: 不同 sessionId 并行；抛错后链尾恢复", async () => {
  const q = new SessionTaskQueue();
  const events: string[] = [];
  let releaseA!: () => void;
  const gateA = new Promise<void>((r) => { releaseA = r; });
  const pa = q.enqueue("a", async () => { events.push("a-start"); await gateA; events.push("a-end"); return 1; });
  const pb = q.enqueue("b", async () => { events.push("b-run"); return 2; });
  const rb = await pb;
  assert.equal(rb, 2);
  assert.ok(events.includes("b-run"));
  assert.ok(!events.includes("a-end"));
  releaseA();
  assert.equal(await pa, 1);

  const failing = q.enqueue("c", async () => { throw new Error("boom"); });
  await assert.rejects(() => failing, /boom/);
  const next = await q.enqueue("c", async () => "ok-after-error");
  assert.equal(next, "ok-after-error");
  await new Promise((r) => setImmediate(r));
  assert.equal(q.getPendingCount("c"), 0);
});

test("IdleEvictionTracker: activeTasks 期间不回收；未超时/超时边界", async () => {
  let now = 1000;
  const evicted: string[] = [];
  const tracker = new IdleEvictionTracker({ idleTimeoutMs: 100, now: () => now, onEvict: (k) => { evicted.push(k); } });
  tracker.register("a");
  tracker.markBusy("a");
  now = 5000;
  assert.deepEqual(tracker.findExpiredKeys(), []);
  assert.deepEqual(await tracker.evictExpired(), []);
  tracker.markIdle("a");
  assert.equal(tracker.getEntry("a")?.activeTasks, 0);
  now += 99;
  assert.deepEqual(await tracker.evictExpired(), []);
  now += 1;
  assert.deepEqual(tracker.findExpiredKeys(), ["a"]);
  assert.deepEqual(await tracker.evictExpired(), ["a"]);
  assert.deepEqual(evicted, ["a"]);
  assert.equal(tracker.getEntry("a"), null);
});

test("IdleEvictionTracker: 嵌套 busy/idle、touch 重置、unregister、onEvict 失败可重试", async () => {
  let now = 0;
  let fail = true;
  const evicted: string[] = [];
  const tracker = new IdleEvictionTracker({
    idleTimeoutMs: 50,
    now: () => now,
    onEvict: async (k) => {
      evicted.push(k);
      if (fail) {
        fail = false;
        throw new Error("evict failed");
      }
    },
  });
  tracker.markBusy("x");
  tracker.markBusy("x");
  tracker.markIdle("x");
  assert.equal(tracker.getEntry("x")?.activeTasks, 1);
  now = 1000;
  assert.deepEqual(await tracker.evictExpired(), []);
  tracker.markIdle("x");
  now += 40;
  tracker.touch("x");
  now += 40;
  assert.deepEqual(await tracker.evictExpired(), []);
  now += 10;
  await assert.rejects(() => tracker.evictExpired(), /evict failed/);
  assert.notEqual(tracker.getEntry("x"), null);
  const ok = await tracker.evictExpired();
  assert.deepEqual(ok, ["x"]);
  tracker.register("y");
  tracker.unregister("y");
  assert.equal(tracker.getEntry("y"), null);
  tracker.setIdleTimeoutMs(10);
  assert.equal(tracker.getIdleTimeoutMs(), 10);
  tracker.start();
  tracker.stop();
});

const project = {
  alias: "demo",
  description: " 项目说明 ",
  permissions: { read: true, write: true, deleteMove: false, exec: false },
};

test("buildSubagentPrompt: 新会话完整约束 + 复用会话精简 + task 模式", () => {
  const full = buildSubagentPrompt({
    project,
    userPrompt: "  做点事  ",
    isNewSession: true,
    publicMcpUrl: " https://mcp.example/x ",
  });
  assert.ok(full.includes("[Web MCP Coder 子代理任务指令]"));
  assert.ok(full.includes("目标项目别名: demo"));
  assert.ok(full.includes("项目说明: 项目说明"));
  assert.ok(full.includes("已开放权限: read"));
  assert.ok(full.includes("未开放权限: deleteMove, exec"));
  assert.ok(full.includes("编程 MCP 地址: https://mcp.example/x"));
  assert.ok(full.includes("执行约束:"));
  assert.ok(full.endsWith("--- 任务内容 ---\n做点事"));
  assert.ok(!full.includes("云端沙箱任务模式"));

  const taskMode = buildSubagentPrompt({
    project, userPrompt: "x", isNewSession: true, publicMcpUrl: null, mode: "task",
  });
  assert.ok(taskMode.includes("云端沙箱任务模式"));

  const cont = buildSubagentPrompt({
    project, userPrompt: "继续", isNewSession: false, publicMcpUrl: null,
  });
  assert.ok(cont.startsWith("[会话续接 · 目标项目: demo]"));
  assert.ok(!cont.includes("执行约束:"));
  assert.ok(cont.endsWith("\n\n继续"));

  const allDenied = buildSubagentPrompt({
    project: { ...project, permissions: { read: false, write: false, deleteMove: false, exec: false } },
    userPrompt: "x", isNewSession: true, publicMcpUrl: null,
  });
  assert.ok(allDenied.includes("已开放权限: 无"));
  assert.ok(allDenied.includes("未开放权限: read, write, deleteMove, exec"));
});

test("buildSessionTitle 首行/截断/空输入", () => {
  assert.equal(buildSessionTitle("\n  第一行  \n第二行"), "第一行");
  assert.equal(buildSessionTitle(""), "未命名会话");
  assert.equal(buildSessionTitle("abcdefghij", 5), "abcd…");
  assert.equal(buildSessionTitle("abc", 5), "abc");
});

test("helpers: 工具日志按时间正序、结果摘要截断、zod issue 格式化", () => {
  const changes = extractToolChangesFromLogs([
    { timestamp: "2026-01-01T00:00:02Z", toolName: "b", targetSummary: "2", status: "ok", durationMs: 2 },
    { timestamp: "2026-01-01T00:00:01Z", toolName: "a", targetSummary: "1", status: "ok", durationMs: 1 },
  ]);
  assert.deepEqual(changes.map((c) => c.toolName), ["a", "b"]);

  assert.equal(formatSubagentResultSummary("  hi\nthere  ", 2, 0), "工具调用 2 次 · hi there");
  assert.equal(formatSubagentResultSummary("ok", 0, 1), "工具调用 0 次 · 自动确认 1 次 · ok");
  const long = "x".repeat(200);
  const summary = formatSubagentResultSummary(long, 1, 0);
  assert.ok(summary.endsWith("…"));
  assert.ok(summary.length <= 160);
  assert.equal(formatZodIssues([{ path: ["a", 1], message: "bad" }, { path: [], message: "root" }]), "a.1: bad; root");
});

test("hasPersistedBrowserProfile 检查特征文件", async () => {
  const dir = mkTmp();
  assert.equal(await hasPersistedBrowserProfile(dir), false);
  fs.mkdirSync(path.join(dir, "Default"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Default", "Cookies"), "x");
  assert.equal(await hasPersistedBrowserProfile(dir), true);
});
