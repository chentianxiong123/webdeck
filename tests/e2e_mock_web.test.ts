/** 端到端：真实 Chrome + mock 聊天网页：扫任务块 → 单子代理 → 回灌原始文本。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { PlaywrightChatPage } from "../src/chatpage.ts";
import { defaultConfig, type BrowserConfig } from "../src/config.ts";
import { WebDeckLoop } from "../src/loop.ts";
import { renderAgentJobBlock } from "../src/protocol.ts";
import { StateStore } from "../src/state.ts";
import { MockChatSite, type MockMessage } from "./helpers/mock_chat_site.ts";
import { mkTmp } from "./helpers.ts";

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

function configFor(dir: string, over: Record<string, any> = {}) {
  const cfg = defaultConfig();
  cfg.workspace = dir;
  cfg.state_dir = path.join(dir, "state");
  cfg.scheduler = { ...cfg.scheduler, max_rounds: 10, timeout_s: 5, max_retries: 0, cooldown_min_s: 0, cooldown_max_s: 0, max_rounds_per_day: 100 };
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

test("mock 网页 E2E：扫任务块 → 单子代理 → 回灌原始文本", { skip: !CHROME, timeout: 40000 }, async () => {
  const block = renderAgentJobBlock({ task: "找 login 定义", scope: "src/auth.ts" });
  const initial: MockMessage[] = [
    { role: "user", text: "帮我看看" },
    { role: "ai", text: "我先让本地子代理查一下。\n\n" + block },
  ];
  const site = await MockChatSite.start({
    initialMessages: initial,
    reply: (q) => `已收到（${q.includes("[webdeck-result]") ? "result" : "?"}）`,
  });
  const dir = mkTmp();
  try {
    await withBrowser(async (browser) => {
      const page = await browser.newPage();
      await page.goto(site.url);
      await page.locator(".ai-msg").first().waitFor({ state: "visible" });
      const chat = new PlaywrightChatPage(page, siteCfg());
      const cfg = configFor(dir);
      const seen: any[] = [];
      const loop = new WebDeckLoop({
        page: chat,
        config: cfg,
        state: new StateStore(cfg.state_dir),
        execute: async (task) => { seen.push(task); return `代理结果:${task.task}`; },
      });
      const rounds = await loop.run(1);
      assert.equal(rounds, 1);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].task, "找 login 定义");
      assert.equal(seen[0].scope, "src/auth.ts");
      const stats = site.stats();
      assert.equal(stats.requests, 1);
      assert.ok(stats.history[0].q.startsWith("[webdeck-result]"));
      assert.ok(stats.history[0].q.includes("```agentresult\n代理结果:找 login 定义\n```"));
      await page.locator(".ai-msg").nth(1).waitFor({ state: "visible" });
      const aiTexts = await page.locator(".ai-msg").allInnerTexts();
      assert.ok(aiTexts[1].includes("已收到（result）"));
      const audit = fs.readFileSync(path.join(cfg.state_dir, "audit.jsonl"), "utf8");
      assert.ok(audit.includes('"event":"job_done"'));
    });
  } finally {
    await site.close();
  }
});

test("mock 网页 E2E：DOM 渲染 <pre><code class=language-agentjob> 也能扫到", { skip: !CHROME, timeout: 40000 }, async () => {
  const block = renderAgentJobBlock({ task: "DOM 查文件", scope: "src/a.ts" });
  const initial: MockMessage[] = [
    { role: "user", text: "开始" },
    { role: "ai", text: "先说话\n\n" + block },
  ];
  const site = await MockChatSite.start({ initialMessages: initial, renderCodeBlocks: true });
  const dir = mkTmp();
  try {
    await withBrowser(async (browser) => {
      const page = await browser.newPage();
      await page.goto(site.url);
      await page.locator("pre code.language-agentjob").waitFor({ state: "visible" });
      const chat = new PlaywrightChatPage(page, siteCfg());
      const cfg = configFor(dir);
      let got = "";
      const loop = new WebDeckLoop({
        page: chat,
        config: cfg,
        state: new StateStore(cfg.state_dir),
        execute: async (task) => { got = `${task.task}|${task.scope}`; return "dom-ok"; },
      });
      assert.equal(await loop.run(1), 1);
      assert.equal(got, "DOM 查文件|src/a.ts");
      assert.ok(site.stats().history[0].q.includes("dom-ok"));
    });
  } finally {
    await site.close();
  }
});
