/** 移植自 webmcp-coder：Gemini 链接/标题/历史切片 + 会话接管纯函数 + Windows 启动纯函数测试。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanGeminiPageTitle,
  extractGeminiConversationId,
  resolveGeminiConversationUrl,
  sliceConversationMessages,
} from "../src/web/gemini_url.ts";
import {
  buildImportedSessionFallbackTitle,
  deriveSyncedProgressText,
  deriveSyncedSessionStatus,
  deriveSyncedSessionTitle,
  findMatchingActiveSession,
  normalizeUrlForMatching,
} from "../src/web/session_import.ts";
import {
  buildWindowsLaunchScript,
  formatNonInteractiveDesktopError,
  formatWindowsArgumentList,
  isInteractiveWindowsDesktop,
  parseWindowsBrowserLaunchOutput,
  quoteWindowsArgument,
} from "../src/web/windows_launch.ts";

test("resolveGeminiConversationUrl 规范化与拒绝", () => {
  assert.equal(resolveGeminiConversationUrl("976752fdcf02a9c1"), "https://gemini.google.com/app/976752fdcf02a9c1");
  assert.equal(resolveGeminiConversationUrl("https://gemini.google.com/app/abcd1"), "https://gemini.google.com/app/abcd1");
  assert.equal(resolveGeminiConversationUrl("https://gemini.google.com/u/2/app/abcd1/"), "https://gemini.google.com/u/2/app/abcd1");
  assert.equal(resolveGeminiConversationUrl("https://gemini.google.com/u/0/app/abcd1"), "https://gemini.google.com/app/abcd1");
  assert.equal(resolveGeminiConversationUrl("/u/3/app/abcd1"), "https://gemini.google.com/u/3/app/abcd1");
  assert.equal(resolveGeminiConversationUrl("u/4/app/abcd1"), "https://gemini.google.com/u/4/app/abcd1");
  assert.equal(resolveGeminiConversationUrl("https://gemini.google.com/app/abcd1?x=1"), "https://gemini.google.com/app/abcd1");
  assert.throws(() => resolveGeminiConversationUrl("   "));
  assert.throws(() => resolveGeminiConversationUrl("bad!"));
  assert.throws(() => resolveGeminiConversationUrl("https://evil.com/app/abcd1"));
  assert.throws(() => resolveGeminiConversationUrl("https://gemini.google.com/app"));
  assert.throws(() => resolveGeminiConversationUrl("ftp://gemini.google.com/app/abcd1"));
});

test("extractGeminiConversationId", () => {
  assert.equal(extractGeminiConversationId("https://gemini.google.com/app/abcd1"), "abcd1");
  assert.equal(extractGeminiConversationId("https://gemini.google.com/u/2/app/abcd_1-x/"), "abcd_1-x");
  assert.equal(extractGeminiConversationId("https://gemini.google.com/app"), null);
  assert.equal(extractGeminiConversationId("https://evil.com/app/abcd1"), null);
  assert.equal(extractGeminiConversationId("not a url"), null);
});

test("cleanGeminiPageTitle", () => {
  assert.equal(cleanGeminiPageTitle("给页面加缓存 - Google Gemini"), "给页面加缓存");
  assert.equal(cleanGeminiPageTitle("Gemini - 我的任务"), "我的任务");
  assert.equal(cleanGeminiPageTitle("Google Gemini"), null);
  assert.equal(cleanGeminiPageTitle("Gemini"), null);
  assert.equal(cleanGeminiPageTitle("   "), null);
  assert.equal(cleanGeminiPageTitle(null), null);
  assert.equal(cleanGeminiPageTitle(undefined), null);
  assert.equal(cleanGeminiPageTitle("  a   b  -  Gemini  "), "a b");
});

test("sliceConversationMessages 裁剪/索引/统计/latestReply", () => {
  const raw = [
    { role: "user" as const, text: " q1 " },
    { role: "assistant" as const, text: "a1" },
    { role: "user" as const, text: "   " },
    { role: "user" as const, text: "q2" },
    { role: "assistant" as const, text: "a2" },
  ];
  const full = sliceConversationMessages(raw, 20);
  assert.equal(full.totalMessages, 4);
  assert.equal(full.truncated, false);
  assert.equal(full.turnCount, 2);
  assert.equal(full.latestReply, "a2");
  assert.deepEqual(full.messages.map((m) => [m.index, m.text]), [[0, "q1"], [1, "a1"], [2, "q2"], [3, "a2"]]);
  const sliced = sliceConversationMessages(raw, 2);
  assert.equal(sliced.truncated, true);
  assert.deepEqual(sliced.messages.map((m) => m.text), ["q2", "a2"]);
  assert.equal(sliced.messages[0].index, 2);
  const clamped = sliceConversationMessages(raw, 0);
  assert.equal(clamped.messages.length, 1);
  const empty = sliceConversationMessages([], 20);
  assert.equal(empty.totalMessages, 0);
  assert.equal(empty.latestReply, null);
  assert.equal(empty.turnCount, 0);
});

const geminiProvider = { resolveConversationUrl: resolveGeminiConversationUrl };

test("normalizeUrlForMatching / findMatchingActiveSession", () => {
  assert.equal(normalizeUrlForMatching(geminiProvider, "https://gemini.google.com/app/abcd1/"), "https://gemini.google.com/app/abcd1");
  const fallbackProvider = { resolveConversationUrl: () => { throw new Error("x"); } };
  assert.equal(normalizeUrlForMatching(fallbackProvider, " https://x/y/// "), "https://x/y");

  const sessions = [
    { sessionId: "s1", status: "closed", conversationUrl: "https://gemini.google.com/app/abcd1" },
    { sessionId: "s2", status: "idle", conversationUrl: null },
    { sessionId: "s3", status: "idle", conversationUrl: "https://gemini.google.com/app/abcd1" },
  ];
  const hit = findMatchingActiveSession(sessions, geminiProvider, "https://gemini.google.com/u/0/app/abcd1/");
  assert.equal(hit?.sessionId, "s3");
  assert.equal(findMatchingActiveSession(sessions, geminiProvider, "https://gemini.google.com/app/nope1"), null);
});

test("buildImportedSessionFallbackTitle", () => {
  assert.equal(buildImportedSessionFallbackTitle("https://gemini.google.com/app/abcd1"), "接管会话 abcd1");
  assert.equal(buildImportedSessionFallbackTitle("https://other/x".slice(0, 12)), "接管会话 https://othe");
});

test("deriveSyncedSessionTitle / status / progress", () => {
  const snapshot = {
    conversationUrl: "https://gemini.google.com/app/abcd1",
    title: "网页标题 - Gemini",
    isGenerating: true,
    hasPendingConfirm: false,
    progressText: "步骤 2",
    messages: [{ role: "user", text: "用户第一句" }],
  };
  assert.equal(deriveSyncedSessionTitle({ currentTitle: "自己的标题", snapshot, preserveExplicitTitle: true }), "自己的标题");
  assert.equal(deriveSyncedSessionTitle({ currentTitle: "自己的标题", snapshot, preserveExplicitTitle: false }), "网页标题 - Gemini");
  assert.equal(
    deriveSyncedSessionTitle({ currentTitle: "", snapshot: { ...snapshot, title: null }, preserveExplicitTitle: false }),
    "用户第一句",
  );
  assert.equal(
    deriveSyncedSessionTitle({ currentTitle: "接管会话 abcd1", snapshot: { ...snapshot, title: null }, preserveExplicitTitle: false }),
    "用户第一句",
  );
  assert.equal(
    deriveSyncedSessionTitle({ currentTitle: "", snapshot: { ...snapshot, title: null, messages: [] }, preserveExplicitTitle: false }),
    "接管会话 abcd1",
  );
  assert.equal(
    deriveSyncedSessionTitle({ currentTitle: "keep", snapshot: { ...snapshot, title: null }, preserveExplicitTitle: false }),
    "keep",
  );

  assert.equal(deriveSyncedSessionStatus("closed", { isGenerating: true, hasPendingConfirm: true }), "closed");
  assert.equal(deriveSyncedSessionStatus("idle", { isGenerating: true, hasPendingConfirm: false }), "running");
  assert.equal(deriveSyncedSessionStatus("idle", { isGenerating: false, hasPendingConfirm: true }), "running");
  assert.equal(deriveSyncedSessionStatus("running", { isGenerating: false, hasPendingConfirm: false }), "idle");

  assert.equal(deriveSyncedProgressText({ isGenerating: false, hasPendingConfirm: true, progressText: "p" }), "p");
  assert.equal(deriveSyncedProgressText({ isGenerating: false, hasPendingConfirm: true, progressText: null }), "等待网页端权限或执行计划确认");
  assert.equal(deriveSyncedProgressText({ isGenerating: true, hasPendingConfirm: false, progressText: "p" }), "p");
  assert.equal(deriveSyncedProgressText({ isGenerating: true, hasPendingConfirm: false, progressText: null }), "网页子代理执行中…");
  assert.equal(deriveSyncedProgressText({ isGenerating: false, hasPendingConfirm: false, progressText: "p" }), null);
});

test("Windows 参数转义与桌面判定", () => {
  assert.equal(quoteWindowsArgument(""), '""');
  assert.equal(quoteWindowsArgument("abc"), "abc");
  assert.equal(quoteWindowsArgument("a b"), '"a b"');
  assert.equal(quoteWindowsArgument('a"b'), '"a\\"b"');
  assert.equal(quoteWindowsArgument("C:\\Program Files\\App\\"), '"C:\\Program Files\\App\\\\"');
  assert.equal(quoteWindowsArgument("a\\\\b"), "a\\\\b");
  assert.equal(formatWindowsArgumentList(["node", "a b", 'c"d']), 'node "a b" "c\\"d"');
  assert.equal(isInteractiveWindowsDesktop({ windowStation: " WinSta0 ", desktop: " Default " }), true);
  assert.equal(isInteractiveWindowsDesktop({ windowStation: "Service-0x0-3e7$", desktop: "Default" }), false);
  assert.equal(isInteractiveWindowsDesktop({ windowStation: "WinSta0", desktop: "Other" }), false);
  assert.ok(formatNonInteractiveDesktopError({ windowStation: "Svc", desktop: "D" }).includes("Svc\\D"));
});

test("parseWindowsBrowserLaunchOutput / buildWindowsLaunchScript", () => {
  assert.deepEqual(parseWindowsBrowserLaunchOutput("noise\n12345\n"), { status: "launched", pid: 12345 });
  assert.deepEqual(parseWindowsBrowserLaunchOutput('{"status":"launched","pid":42}'), { status: "launched", pid: 42 });
  assert.deepEqual(parseWindowsBrowserLaunchOutput('{"status":"launched","pid":"bad"}'), { status: "launched", pid: null });
  assert.deepEqual(parseWindowsBrowserLaunchOutput("junk\n{\"status\":\"launched\",\"pid\":7}\n"), { status: "launched", pid: 7 });
  assert.deepEqual(
    parseWindowsBrowserLaunchOutput('{"status":"non_interactive_desktop","windowStation":" Svc ","desktop":" D "}'),
    { status: "non_interactive_desktop", desktop: { windowStation: "Svc", desktop: "D" } },
  );
  assert.deepEqual(parseWindowsBrowserLaunchOutput(""), { status: "launched", pid: null });
  const script = buildWindowsLaunchScript();
  assert.ok(script.includes("WinSta0"));
  assert.ok(script.includes("Start-Process"));
  assert.ok(script.includes("non_interactive_desktop"));
});
