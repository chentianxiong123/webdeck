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
import { AgentPool } from "../src/workers.ts";
import { MultiLoopRunner } from "../src/multi_loop.ts";
import { TabSupervisor } from "../src/tab_supervisor.ts";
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

test("mock 网页 E2E：格式错 → 自动提醒 → 模型纠正 → 执行回灌", { skip: !CHROME, timeout: 40000 }, async () => {
  const initial: MockMessage[] = [
    { role: "user", text: "开始" },
    { role: "ai", text: "```agentjob\ntask = 格式错的任务\nextra = bad\n```" },
  ];
  const site = await MockChatSite.start({
    initialMessages: initial,
    reply: (q) => {
      if (q.includes("格式不对")) return renderAgentJobBlock({ task: "纠正后的任务", scope: "src/b.ts" });
      return "收到结果";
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
      const seen: any[] = [];
      const loop = new WebDeckLoop({
        page: chat, config: cfg, state: new StateStore(cfg.state_dir),
        execute: async (task) => { seen.push(task); return `修正结果:${task.task}`; },
      });
      assert.equal(await loop.run(1), 1);
      const stats = site.stats();
      assert.equal(stats.requests, 2);
      assert.match(stats.history[0].q, /格式不对/);
      assert.ok(stats.history[1].q.includes("修正结果:纠正后的任务"));
      assert.equal(seen.length, 1);
      assert.equal(seen[0].scope, "src/b.ts");
    });
  } finally {
    await site.close();
  }
});

test("mock 网页 E2E：连续多轮回灌链（每轮回灌触发下一轮任务块）", { skip: !CHROME, timeout: 90000 }, async () => {
  const initial: MockMessage[] = [
    { role: "user", text: "开始" },
    { role: "ai", text: "先派第一轮\n\n" + renderAgentJobBlock({ task: "第1轮", scope: "s" }) },
  ];
  const site = await MockChatSite.start({
    initialMessages: initial,
    delayMs: 10,
    reply: (_q, index) => {
      if (index < 2) return renderAgentJobBlock({ task: `第${index + 2}轮`, scope: "s" });
      return "全部完成";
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
      const seen: string[] = [];
      const loop = new WebDeckLoop({
        page: chat, config: cfg, state: new StateStore(cfg.state_dir),
        execute: async (task) => { seen.push(task.task); return `结果:${task.task}`; },
      });
      assert.equal(await loop.run(3), 3);
      assert.deepEqual(seen, ["第1轮", "第2轮", "第3轮"]);
      const stats = site.stats();
      assert.equal(stats.requests, 3);
      assert.ok(stats.history.every((h) => h.q.startsWith("[webdeck-result]")));
      assert.ok(stats.history[0].q.includes("结果:第1轮"));
      assert.ok(stats.history[2].q.includes("结果:第3轮"));
    });
  } finally {
    await site.close();
  }
});

test("mock 网页 E2E：多个 web chat + 多个下游 agent 共存，目标指向清晰", { skip: !CHROME, timeout: 60000 }, async () => {
  const siteA = await MockChatSite.start({
    initialMessages: [
      { role: "user", text: "开始A" },
      { role: "ai", text: "派给 coder\n\n" + renderAgentJobBlock({ task: "任务A", scope: "a.ts", agent: "coder" }) },
    ],
    reply: () => "收到A结果",
  });
  const siteB = await MockChatSite.start({
    initialMessages: [
      { role: "user", text: "开始B" },
      { role: "ai", text: "派给 reviewer\n\n" + renderAgentJobBlock({ task: "任务B", scope: "b.ts", agent: "reviewer" }) },
    ],
    reply: () => "收到B结果",
  });
  const dir = mkTmp();
  try {
    await withBrowser(async (browser) => {
      const pageA = await browser.newPage();
      const pageB = await browser.newPage();
      await pageA.goto(siteA.url);
      await pageB.goto(siteB.url);
      await pageA.locator(".ai-msg").first().waitFor({ state: "visible" });
      await pageB.locator(".ai-msg").first().waitFor({ state: "visible" });
      const cfg = configFor(dir);
      cfg.agents = {
        coder: { ...cfg.agent, mode: "openai", model: "coder" },
        reviewer: { ...cfg.agent, mode: "openai", model: "reviewer" },
      };
      cfg.targets = [
        { id: "pageA", browser: { ...siteCfg(), page_url_contains: siteA.url } },
        { id: "pageB", browser: { ...siteCfg(), page_url_contains: siteB.url } },
      ];
      let active = 0;
      let peak = 0;
      const calls: string[] = [];
      const worker = (name: string) => ({
        async chat(_s: string, user: string) {
          calls.push(`${name}:${user}`);
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 80));
          active -= 1;
          return `${name.toUpperCase()} 结果 for ${user}`;
        },
        async close() {},
      });
      const pool = new AgentPool(cfg, {
        default: worker("default"),
        coder: worker("coder"),
        reviewer: worker("reviewer"),
      });
      try {
        const runner = new MultiLoopRunner({
          targets: [
            { id: cfg.targets[0].id, chat: new PlaywrightChatPage(pageA, cfg.targets[0].browser) },
            { id: cfg.targets[1].id, chat: new PlaywrightChatPage(pageB, cfg.targets[1].browser) },
          ],
          config: cfg,
          execute: (task) => pool.run(task),
        });
        const rounds = await runner.run(1);
        assert.deepEqual(rounds, { pageA: 1, pageB: 1 });
        assert.equal(peak, 2, "两个不同 agent 应并行执行");
        assert.ok(calls.some((c) => c.startsWith("coder:") && c.includes("任务A")));
        assert.ok(calls.some((c) => c.startsWith("reviewer:") && c.includes("任务B")));
        const qa = siteA.stats().history[0].q;
        const qb = siteB.stats().history[0].q;
        assert.ok(qa.startsWith("[webdeck-result] page=pageA agent=coder"));
        assert.ok(qb.startsWith("[webdeck-result] page=pageB agent=reviewer"));
        assert.ok(qa.includes("CODER 结果") && qa.includes("任务A"));
        assert.ok(qb.includes("REVIEWER 结果") && qb.includes("任务B"));
        assert.ok(!qa.includes("REVIEWER") && !qb.includes("CODER"));
        assert.ok(fs.existsSync(path.join(cfg.state_dir, "targets", "pageA", "conversation.json")));
        assert.ok(fs.existsSync(path.join(cfg.state_dir, "targets", "pageB", "conversation.json")));
        await pageA.locator(".ai-msg").nth(1).waitFor({ state: "visible" });
        await pageB.locator(".ai-msg").nth(1).waitFor({ state: "visible" });
        assert.ok((await pageA.locator(".ai-msg").nth(1).innerText()).includes("收到A结果"));
        assert.ok((await pageB.locator(".ai-msg").nth(1).innerText()).includes("收到B结果"));
      } finally {
        await pool.close();
      }
    });
  } finally {
    await siteA.close();
    await siteB.close();
  }
});


test("mock 网页 E2E：当天只开一个平台能跑，后来开另一个平台 tab 自动接管", { skip: !CHROME, timeout: 60000 }, async () => {
  const siteA = await MockChatSite.start({
    initialMessages: [
      { role: "user", text: "开始A" },
      { role: "ai", text: renderAgentJobBlock({ task: "ST任务", scope: "a.ts" }) },
    ],
    reply: () => "A收到",
  });
  const siteB = await MockChatSite.start({
    initialMessages: [
      { role: "user", text: "开始B" },
      { role: "ai", text: renderAgentJobBlock({ task: "DB任务", scope: "b.ts" }) },
    ],
    reply: () => "B收到",
  });
  const dir = mkTmp();
  try {
    await withBrowser(async (browser) => {
      const pageA = await browser.newPage();
      await pageA.goto(siteA.url);
      await pageA.locator(".ai-msg").first().waitFor({ state: "visible" });
      const cfg = configFor(dir);
      const base = siteCfg();
      cfg.targets = [
        { id: "st", browser: { ...base, page_url_contains: siteA.url } },
        { id: "db", browser: { ...base, page_url_contains: siteB.url } },
      ];
      const group: any = { browser, pages: [], missingTargets: [], close: async () => undefined };
      const results: string[] = [];
      const sup = new TabSupervisor({
        config: cfg,
        group,
        execute: async (task) => { results.push(`${task.task}|${task.agent || ""}`); return `res:${task.task}`; },
        pollIntervalMs: 100000,
      });
      const waitFor = async (pred: () => boolean, timeout = 10000) => {
        const end = Date.now() + timeout;
        while (Date.now() < end) {
          if (pred()) return;
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error("wait timeout");
      };
      try {
        await sup.start();
        assert.deepEqual(sup.status().map((s) => s.id), ["st"]);
        assert.deepEqual(sup.missingTargets(), ["db"]);
        await waitFor(() => siteA.stats().requests === 1);
        assert.ok(siteA.stats().history[0].q.startsWith("[webdeck-result] page=st"));
        assert.ok(siteA.stats().history[0].q.includes("res:ST任务"));
        assert.deepEqual(results, ["ST任务|"]);

        // 第二平台后开：自动挂载，st 不受影响
        const pageB = await browser.newPage();
        await pageB.goto(siteB.url);
        await pageB.locator(".ai-msg").first().waitFor({ state: "visible" });
        await sup.reconcile();
        assert.deepEqual(sup.status().map((s) => s.id).sort(), ["db", "st"]);
        assert.equal(sup.missingTargets().length, 0);
        await waitFor(() => siteB.stats().requests === 1);
        assert.ok(siteB.stats().history[0].q.startsWith("[webdeck-result] page=db"));
        assert.ok(siteB.stats().history[0].q.includes("res:DB任务"));
        assert.equal(siteA.stats().requests, 1);
        assert.deepEqual(results, ["ST任务|", "DB任务|"]);

        // 关掉 st 页：自动卸载；db 保留
        await pageA.close();
        await sup.reconcile();
        assert.deepEqual(sup.status().map((s) => s.id), ["db"]);
      } finally {
        sup.stop();
      }
    });
  } finally {
    await siteA.close();
    await siteB.close();
  }
});
