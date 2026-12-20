/** mock 网页框架专项测试（mock_chat_site.ts 自身行为：DOM 渲染/并发统计/代码块 DOM/转义）。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium, type Browser } from "playwright";
import { MockChatSite } from "./helpers/mock_chat_site.ts";

function findChrome(): string | null {
  for (const c of [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"]) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}
const CHROME = findChrome();

async function withBrowser<T>(fn: (b: Browser) => Promise<T>): Promise<T> {
  const browser = await chromium.launch({ executablePath: CHROME!, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    return await fn(browser);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

test("mock 站：/ask 统计 requests/inFlight/maxConcurrent/history", { skip: !CHROME, timeout: 30000 }, async () => {
  const site = await MockChatSite.start({ delayMs: 80, reply: (q, i) => `r${i}:${q}` });
  try {
    const res = await Promise.all([
      fetch(`${site.url}ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: "a" }) }).then((r) => r.json()),
      fetch(`${site.url}ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: "b" }) }).then((r) => r.json()),
    ]);
    assert.deepEqual(res.map((x) => x.answer).sort(), ["r0:a", "r1:b"].sort().map((s) => s).sort());
    let stats = site.stats();
    assert.equal(stats.requests, 2);
    assert.equal(stats.maxConcurrent, 2);
    assert.equal(stats.inFlight, 0);
    assert.equal(stats.history.length, 2);
    for (const h of stats.history) {
      assert.ok(h.end >= h.start);
      assert.ok(h.end - h.start >= 0.07);
    }
    await fetch(`${site.url}ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: "c" }) });
    stats = site.stats();
    assert.equal(stats.requests, 3);
    assert.equal(stats.maxConcurrent, 2);
    assert.equal(site.messagesSnapshot().filter((m) => m.role === "ai").length, 3);
  } finally {
    await site.close();
  }
});

test("mock 站：reply 抛错返回 500 且 inFlight 归零；/messages 返回追加历史", async () => {
  const site = await MockChatSite.start({ reply: () => { throw new Error("boom"); } });
  try {
    const res = await fetch(`${site.url}ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: "x" }) });
    assert.equal(res.status, 500);
    assert.equal(site.stats().inFlight, 0);
    assert.equal(site.stats().history[0].end >= site.stats().history[0].start, true);
    const msgs = await (await fetch(`${site.url}messages`)).json();
    assert.deepEqual(msgs, []);
    assert.equal((await fetch(`${site.url}unknown`)).status, 404);
  } finally {
    await site.close();
  }
});

test("mock 站：初始消息渲染 + 普通文本/代码块 DOM 两种模式 + </script> 转义", { skip: !CHROME, timeout: 30000 }, async () => {
  const initial = [
    { role: "user" as const, text: "你好" },
    { role: "ai" as const, text: "普通回答 </script> 仍显示" },
  ];
  const plain = await MockChatSite.start({ initialMessages: initial, reply: () => "回复" });
  try {
    await withBrowser(async (browser) => {
      const page = await browser.newPage();
      await page.goto(plain.url);
      await page.locator(".ai-msg").first().waitFor({ state: "visible" });
      assert.equal(await page.locator(".user-msg").first().innerText(), "你好");
      assert.ok((await page.locator(".ai-msg").first().innerText()).includes("</script> 仍显示"));
      assert.equal(await page.locator("pre code").count(), 0);
      await page.fill("#input", "发一条");
      await page.locator("#send-btn").click();
      await page.locator(".ai-msg").nth(1).waitFor({ state: "visible" });
      assert.equal(await page.locator(".ai-msg").nth(1).innerText(), "回复");
      assert.equal(plain.stats().requests, 1);
    });
  } finally {
    await plain.close();
  }

  const fenced = "前言\n\n```agentjob\nbegin subagent call r1\nid = r1\nbegin job t1\ntype = collect\nend job\nend subagent call\n```\n\n后记";
  const rich = await MockChatSite.start({
    initialMessages: [
      { role: "user", text: "开始" },
      { role: "ai", text: fenced },
    ],
    renderCodeBlocks: true,
    reply: () => "ok",
  });
  try {
    await withBrowser(async (browser) => {
      const page = await browser.newPage();
      await page.goto(rich.url);
      await page.locator(".ai-msg").first().waitFor({ state: "visible" });
      assert.equal(await page.locator(".ai-msg pre code.language-agentjob").count(), 1);
      const inner = await page.locator(".ai-msg").first().innerText();
      assert.ok(!inner.includes("```agentjob"), "DOM 渲染后 innerText 不应包含 fence 标记");
      assert.ok(inner.includes("id = r1"));
    });
  } finally {
    await rich.close();
  }
});
