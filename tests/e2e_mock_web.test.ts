/** 端到端：真实 Chrome + mock 聊天网页（参考 AIweb2mcp mock_llm_site.py）。
 * 只压「扫任务块 → 调度 → 回灌结果 → 网页回复」两件事。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { PlaywrightChatPage } from "../src/chatpage.ts";
import { defaultConfig, type BrowserConfig } from "../src/config.ts";
import { WebDeckLoop } from "../src/loop.ts";
import { renderAgentJobBlock, type ResultItem, type Task } from "../src/protocol.ts";
import { StateStore } from "../src/state.ts";
import { MockChatSite, type MockMessage } from "./helpers/mock_chat_site.ts";
import { item, mkTmp } from "./helpers.ts";

function findChrome(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean) as string[];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

const CHROME = findChrome();

function siteCfg(over: Partial<BrowserConfig> = {}): BrowserConfig {
  return {
    ...defaultConfig().browser,
    assistant_selector: ".ai-msg",
    message_list_selector: "",
    user_message_selector: ".user-msg",
    exclude_selectors: [".toolbar"],
    generating_selector: "#loading.typing",
    input_selector: "#input",
    send_selector: "#send-btn",
    poll_interval_s: 0.03,
    stable_rounds: 3,
    fallback_stable_rounds: 3,
    turn_timeout_s: 15,
    captcha_wait_s: 1,
    typing_max_len: 15,
    typing_delay_min_ms: 5,
    typing_delay_max_ms: 10,
    answer_max_len: 4000,
    ...over,
  };
}

function jobBlock(roundId: string, jobIds: string[], extraTask: Record<string, any> = {}): string {
  return renderAgentJobBlock({
    tool: "subagent",
    call_id: roundId,
    id: roundId,
    jobs: jobIds.map((id) => ({
      id,
      type: "collect",
      goal: `处理任务 ${id}`,
      acceptance: `返回 ${id} 的结果或明确失败`,
      payload: `p-${id}`,
      ...extraTask,
    })),
  } as any);
}

function configFor(dir: string, over: Record<string, any> = {}) {
  const cfg = defaultConfig();
  cfg.workspace = dir;
  cfg.state_dir = path.join(dir, "state");
  cfg.scheduler = { max_concurrency: 2, max_rounds: 10, timeout_s: 5, max_retries: 0 };
  Object.assign(cfg, over);
  return cfg;
}

async function withBrowser<T>(fn: (browser: Browser) => Promise<T>): Promise<T> {
  const browser = await chromium.launch({
    executablePath: CHROME!,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    return await fn(browser);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

test("mock 网页 E2E：扫任务块 → 子任务 → 回灌结果", { skip: !CHROME, timeout: 40000 }, async () => {
  const initial: MockMessage[] = [
    { role: "user", text: "请开始" },
    { role: "ai", text: "收到，我分一个任务。\n\n" + jobBlock("r1", ["t1"]) },
  ];
  const site = await MockChatSite.start({
    initialMessages: initial,
    reply: (q) => `已收到结果（${q.includes("[webdeck-result] call_id=r1") ? "r1" : "?"}）`,
  });
  const dir = mkTmp();
  try {
    await withBrowser(async (browser) => {
      const page = await browser.newPage();
      await page.goto(site.url);
      await page.locator(".ai-msg").first().waitFor({ state: "visible" });
      const chat = new PlaywrightChatPage(page, siteCfg());
      const cfg = configFor(dir);
      const calls: string[] = [];
      const loop = new WebDeckLoop({
        page: chat,
        config: cfg,
        state: new StateStore(cfg.state_dir),
        execute: async (task: Task): Promise<ResultItem> => {
          calls.push(task.id);
          return item(task.id, "found", { summary: "status=found" });
        },
      });
      const rounds = await loop.run(1);
      assert.equal(rounds, 1);
      assert.deepEqual(calls, ["t1"]);
      const stats = site.stats();
      assert.equal(stats.requests, 1);
      assert.ok(stats.history[0].q.startsWith("[webdeck-result] call_id=r1 tool=subagent"));
      assert.ok(stats.history[0].q.includes("begin result t1"));
      await page.locator(".ai-msg").nth(1).waitFor({ state: "visible" });
      const aiTexts = await page.locator(".ai-msg").allInnerTexts();
      assert.equal(aiTexts.length, 2);
      assert.ok(aiTexts[1].includes("已收到结果（r1）"));
      const audit = fs.readFileSync(path.join(cfg.state_dir, "audit.jsonl"), "utf8");
      assert.ok(audit.includes('"event":"job_done"'));
    });
  } finally {
    await site.close();
  }
});

test("mock 网页压力测：多轮循环 + 慢回复 + 多任务扇出", { skip: !CHROME, timeout: 90000 }, async () => {
  const ROUNDS = 8;
  const initial: MockMessage[] = [
    { role: "user", text: "开始压力任务" },
    { role: "ai", text: "第一轮\n\n" + jobBlock("r0", ["r0a", "r0b"]) },
  ];
  const site = await MockChatSite.start({
    initialMessages: initial,
    delayMs: 40,
    reply: (q, index) => {
      assert.ok(q.startsWith("[webdeck-result] call_id=r"), `回灌内容格式异常: ${q.slice(0, 40)}`);
      if (index + 1 >= ROUNDS) return "ALL_DONE";
      const n = index + 1;
      return `下一轮\n\n` + jobBlock(`r${n}`, [`r${n}a`, `r${n}b`]);
    },
  });
  const dir = mkTmp();
  try {
    await withBrowser(async (browser) => {
      const page = await browser.newPage();
      await page.goto(site.url);
      await page.locator(".ai-msg").first().waitFor({ state: "visible" });
      const chat = new PlaywrightChatPage(page, siteCfg());
      const cfg = configFor(dir);
      const called: string[] = [];
      const loop = new WebDeckLoop({
        page: chat,
        config: cfg,
        state: new StateStore(cfg.state_dir),
        execute: async (task: Task): Promise<ResultItem> => {
          called.push(task.id);
          return item(task.id, "found", { summary: `ok-${task.id}` });
        },
      });
      const rounds = await loop.run(ROUNDS);
      assert.equal(rounds, ROUNDS);
      assert.deepEqual(called, Array.from({ length: ROUNDS }, (_, i) => [`r${i}a`, `r${i}b`]).flat());
      await page.locator(".ai-msg").nth(ROUNDS).waitFor({ state: "visible" });
      await page.waitForFunction((n) => {
        const nodes = document.querySelectorAll(".ai-msg");
        return nodes.length >= n && String(nodes[nodes.length - 1]?.textContent || "").includes("ALL_DONE");
      }, ROUNDS + 1);
      const stats = site.stats();
      assert.equal(stats.requests, ROUNDS);
      assert.equal(stats.maxConcurrent, 1, "单页只能有一个活跃回灌循环");
      assert.equal(stats.inFlight, 0);
      for (const h of stats.history) assert.ok(h.end >= h.start);
      const aiTexts = await page.locator(".ai-msg").allInnerTexts();
      assert.equal(aiTexts.length, ROUNDS + 1);
      assert.equal(aiTexts[aiTexts.length - 1].trim(), "ALL_DONE");
      const audit = fs.readFileSync(path.join(cfg.state_dir, "audit.jsonl"), "utf8");
      assert.equal((audit.match(/"event":"job_done"/g) || []).length, ROUNDS);
      assert.ok(!audit.includes('"event":"protocol_error"'), "多轮压力测不应出现协议错误（含换行被 normalize 掉的问题）");
    });
  } finally {
    await site.close();
  }
});

test("mock 网页压力测：超长结果文本回灌（走 fill/粘贴 + 长 prompt 锚定）", { skip: !CHROME, timeout: 40000 }, async () => {
  const site = await MockChatSite.start({
    initialMessages: [
      { role: "user", text: "查一下" },
      { role: "ai", text: "任务如下\n\n" + jobBlock("big", ["tbig"]) },
    ],
    reply: () => "长结果已收到",
  });
  const dir = mkTmp();
  try {
    await withBrowser(async (browser) => {
      const page = await browser.newPage();
      await page.goto(site.url);
      await page.locator(".ai-msg").first().waitFor({ state: "visible" });
      const chat = new PlaywrightChatPage(page, siteCfg());
      const cfg = configFor(dir);
      const bigSummary = "长内容".repeat(900); // ~2700 中文字符
      const loop = new WebDeckLoop({
        page: chat,
        config: cfg,
        state: new StateStore(cfg.state_dir),
        execute: async (task: Task) => item(task.id, "found", { summary: bigSummary }),
      });
      const rounds = await loop.run(1);
      assert.equal(rounds, 1);
      assert.equal(site.stats().requests, 1);
      assert.ok(site.stats().history[0].q.includes(bigSummary));
      await page.locator(".ai-msg").nth(1).waitFor({ state: "visible" });
      const aiTexts = await page.locator(".ai-msg").allInnerTexts();
      assert.ok(aiTexts[aiTexts.length - 1].includes("长结果已收到"));
    });
  } finally {
    await site.close();
  }
});


test("mock 网页 E2E：Markdown 渲染成 <pre><code class=language-agentjob> DOM 块", { skip: !CHROME, timeout: 60000 }, async () => {
  const site = await MockChatSite.start({
    renderCodeBlocks: true,
    initialMessages: [
      { role: "user", text: "开始 DOM 块任务" },
      { role: "ai", text: "任务如下\n\n" + jobBlock("r0", ["t0"]) },
    ],
    reply: (q, index) => {
      if (index === 0) return "下一轮\n\n" + jobBlock("r1", ["t1"]);
      return "DOM_ALL_DONE";
    },
  });
  const dir = mkTmp();
  try {
    await withBrowser(async (browser) => {
      const page = await browser.newPage();
      await page.goto(site.url);
      await page.locator(".ai-msg").first().waitFor({ state: "visible" });
      // 确认页面确实是 DOM 代码块（innerText 没有 fence 标记）
      assert.equal(await page.locator("pre code.language-agentjob").count(), 1);
      assert.ok(!(await page.locator(".ai-msg").first().innerText()).includes("```agentjob"));
      const chat = new PlaywrightChatPage(page, siteCfg());
      const cfg = configFor(dir);
      const called: string[] = [];
      const loop = new WebDeckLoop({
        page: chat,
        config: cfg,
        state: new StateStore(cfg.state_dir),
        execute: async (task: Task) => {
          called.push(task.id);
          return item(task.id, "found", { summary: `dom-ok-${task.id}` });
        },
      });
      const rounds = await loop.run(2);
      assert.equal(rounds, 2);
      assert.deepEqual(called, ["t0", "t1"]);
      assert.equal(site.stats().requests, 2);
      await page.locator(".ai-msg").nth(2).waitFor({ state: "visible" });
      await page.waitForFunction(() => {
        const nodes = document.querySelectorAll(".ai-msg");
        return String(nodes[nodes.length - 1]?.textContent || "").includes("DOM_ALL_DONE");
      });
      assert.ok((await page.locator("pre code.language-agentjob").count()) >= 2);
      const audit = fs.readFileSync(path.join(cfg.state_dir, "audit.jsonl"), "utf8");
      assert.ok(!audit.includes('"event":"protocol_error"'));
    });
  } finally {
    await site.close();
  }
});


test("mock 网页 E2E：一轮多子代理并行扇出", { skip: !CHROME, timeout: 40000 }, async () => {
  const site = await MockChatSite.start({
    initialMessages: [
      { role: "user", text: "并行查三件事" },
      { role: "ai", text: "分三个子任务\n\n" + jobBlock("multi", ["t1", "t2", "t3"]) },
    ],
    reply: () => "三个子任务都已收到",
  });
  const dir = mkTmp();
  try {
    await withBrowser(async (browser) => {
      const page = await browser.newPage();
      await page.goto(site.url);
      await page.locator(".ai-msg").first().waitFor({ state: "visible" });
      const chat = new PlaywrightChatPage(page, siteCfg());
      const cfg = configFor(dir, {
        scheduler: { max_concurrency: 3, max_rounds: 3, timeout_s: 5, max_retries: 0 },
      });
      let active = 0;
      let peak = 0;
      let firstStart = 0;
      let allDone = 0;
      let done = 0;
      const seen: string[] = [];
      const loop = new WebDeckLoop({
        page: chat,
        config: cfg,
        state: new StateStore(cfg.state_dir),
        execute: async (task: Task) => {
          if (!firstStart) firstStart = Date.now();
          active += 1;
          peak = Math.max(peak, active);
          seen.push(task.id);
          await new Promise((r) => setTimeout(r, 100));
          active -= 1;
          done += 1;
          if (done === 3) allDone = Date.now();
          return item(task.id, "found", { summary: `fan-${task.id}` });
        },
      });
      const rounds = await loop.run(1);
      assert.equal(rounds, 1);
      assert.equal(peak, 3, "三个子代理应并行执行");
      assert.deepEqual([...seen].sort(), ["t1", "t2", "t3"]);
      const subagentSpan = allDone - firstStart;
      assert.ok(subagentSpan < 280, `并行子代理耗时应明显小于串行 300ms，实际 ${subagentSpan}ms`);
      assert.equal(site.stats().requests, 1);
      const q = site.stats().history[0].q;
      for (const id of ["t1", "t2", "t3"]) assert.ok(q.includes(`begin result ${id}`));
      await page.locator(".ai-msg").nth(1).waitFor({ state: "visible" });
      assert.ok((await page.locator(".ai-msg").last().innerText()).includes("三个子任务都已收到"));
    });
  } finally {
    await site.close();
  }
});
