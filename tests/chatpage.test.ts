import { test } from "node:test";
import assert from "node:assert/strict";
import { PlaywrightChatPage } from "../src/chatpage.ts";
import { defaultConfig, type BrowserConfig } from "../src/config.ts";
import { BrowserError, LoginExpiredError } from "../src/errors.ts";

function mkCfg(over: Partial<BrowserConfig> = {}): BrowserConfig {
  return {
    ...defaultConfig().browser,
    assistant_selector: "ans",
    message_list_selector: "msgs",
    input_selector: "inp",
    send_selector: "send",
    poll_interval_s: 0.001,
    stable_rounds: 2,
    turn_timeout_s: 1,
    ...over,
  };
}

function genericLocator() {
  return {
    count: async () => 1,
    first: () => ({ waitFor: async () => undefined }),
    nth: () => ({ evaluate: async () => "hello", innerText: async () => "hello", isVisible: async () => true }),
    last: () => ({ innerText: async () => "hello" }),
  };
}

test("PlaywrightChatPage 构造校验", () => {
  const page: any = {};
  assert.throws(() => new PlaywrightChatPage(page, mkCfg({ assistant_selector: "", message_list_selector: "" })), BrowserError);
  assert.throws(() => new PlaywrightChatPage(page, mkCfg({ input_selector: "" })), BrowserError);
  // send_selector 可空：无发送按钮时回退 Enter（商汤）
  assert.ok(new PlaywrightChatPage(page, mkCfg({ send_selector: "" })));
});

test("snapshot 读取与异常兜底", async () => {
  const cfg = mkCfg();
  const p1: any = { evaluate: async () => ({ count: 2, latestText: "hi" }) };
  const page1 = new PlaywrightChatPage(p1, cfg);
  assert.deepEqual(await page1.snapshot(), [2, "hi"]);
  const p2: any = { evaluate: async () => { throw new Error("page gone"); } };
  assert.deepEqual(await new PlaywrightChatPage(p2, cfg).snapshot(), [0, ""]);
});

test("login URL 与登录入口选择器报 LoginExpiredError", async () => {
  const cfg = mkCfg({ login_url_contains: "/login" });
  const p1: any = { url: () => "https://site/login?x=1", evaluate: async () => ({ count: 0, latestText: "" }) };
  const page1 = new PlaywrightChatPage(p1, cfg);
  await assert.rejects(() => page1.waitForTurn(), LoginExpiredError);
  await assert.rejects(() => page1.submit("hi"), LoginExpiredError);

  const cfg2 = mkCfg({ logged_out_selector: ".login-btn" });
  const p2: any = {
    url: () => "https://site/chat",
    locator: (sel: string) =>
      sel === ".login-btn"
        ? { count: async () => 1, nth: () => ({ isVisible: async () => true }) }
        : genericLocator(),
    evaluate: async () => ({ count: 0, latestText: "" }),
  };
  await assert.rejects(() => new PlaywrightChatPage(p2, cfg2).waitForTurn(), LoginExpiredError);
});

test("waitForTurn 快照路径：稳定后返回、afterKey 后等新回答", async () => {
  const cfg = mkCfg();
  const state = { text: "hello" };
  const p: any = {
    url: () => "https://site/chat",
    evaluate: async () => ({ count: 1, latestText: state.text }),
  };
  const page = new PlaywrightChatPage(p, cfg);
  const t1 = await page.waitForTurn();
  assert.equal(t1.text, "hello");
  assert.ok(t1.key.startsWith("assistant:1:"));
  state.text = "hello2";
  const t2 = await page.waitForTurn(t1.key);
  assert.equal(t2.text, "hello2");
});

test("waitForTurn 快照永不就绪时超时报错", async () => {
  const cfg = mkCfg({ turn_timeout_s: 0.05, stable_rounds: 5 });
  const p: any = {
    url: () => "https://site/chat",
    evaluate: async () => { throw new Error("no dom"); },
  };
  await assert.rejects(() => new PlaywrightChatPage(p, cfg).waitForTurn(), BrowserError);
});

test("waitForTurn pendingPrompt 走 observer.waitAnswer", async () => {
  const cfg = mkCfg();
  const p: any = {
    url: () => "https://site/chat",
    evaluate: async (fn: any) => {
      if (fn?.name === "observerInit") return undefined;
      if (fn?.name === "waitPromise") return "done";
      if (String(fn).includes("latestText")) return { count: 1, latestText: "hello" };
      return undefined;
    },
    locator: () => genericLocator(),
  };
  const page = new PlaywrightChatPage(p, cfg);
  (page as any).pendingPrompt = "prompt";
  const turn = await page.waitForTurn();
  assert.equal(turn.text, "hello");
});

test("submit 成功路径（长文 fill + 发送点击清空输入框确认）", async () => {
  const cfg = mkCfg({ typing_max_len: 4 });
  let value = "";
  const calls: string[] = [];
  const editor = {
    waitFor: async () => undefined,
    boundingBox: async () => null,
    click: async () => { calls.push("editor-click"); },
    pressSequentially: async (ch: string) => { value += ch; calls.push(`type:${ch}`); },
    fill: async (t: string) => { value = t; calls.push("fill"); },
    evaluate: async () => value,
  };
  const button = {
    isVisible: async () => true,
    isEnabled: async () => true,
    getAttribute: async () => null,
    boundingBox: async () => null,
    click: async () => { calls.push("send-click"); value = ""; },
  };
  const p: any = {
    url: () => "https://site/chat",
    bringToFront: async () => undefined,
    context: () => ({ newCDPSession: async () => ({ send: async () => undefined }) }),
    locator: (sel: string) => {
      if (sel === cfg.input_selector) return { first: () => editor };
      if (sel === cfg.send_selector) return { first: () => button };
      return { count: async () => 0, first: () => ({}), nth: () => ({ isVisible: async () => false }) };
    },
    evaluate: async (fn: any) =>
      String(fn).includes("latestText") ? { count: 0, latestText: "" } : undefined,
    keyboard: { press: async () => undefined, insertText: async () => undefined },
  };
  const page = new PlaywrightChatPage(p, cfg);
  await page.submit("hello");
  assert.equal((page as any).pendingPrompt, "hello");
  assert.ok(calls.includes("fill"));
  assert.ok(calls.includes("send-click"));
});

test("submit 短文走拟人打字路径", async () => {
  const cfg = mkCfg({ typing_max_len: 50 });
  let value = "";
  const calls: string[] = [];
  const editor = {
    waitFor: async () => undefined,
    boundingBox: async () => null,
    click: async () => { calls.push("editor-click"); },
    pressSequentially: async (ch: string) => { value += ch; calls.push(`type:${ch}`); },
    fill: async () => { calls.push("fill"); },
    evaluate: async () => value,
  };
  const button = {
    isVisible: async () => true,
    isEnabled: async () => true,
    getAttribute: async () => null,
    boundingBox: async () => null,
    click: async () => { calls.push("send-click"); value = ""; },
  };
  const p: any = {
    url: () => "https://site/chat",
    bringToFront: async () => undefined,
    context: () => ({ newCDPSession: async () => ({ send: async () => undefined }) }),
    locator: (sel: string) => {
      if (sel === cfg.input_selector) return { first: () => editor };
      if (sel === cfg.send_selector) return { first: () => button };
      return { count: async () => 0, first: () => ({}), nth: () => ({ isVisible: async () => false }) };
    },
    evaluate: async (fn: any) =>
      String(fn).includes("latestText") ? { count: 0, latestText: "" } : undefined,
    keyboard: { press: async () => undefined, insertText: async () => undefined },
  };
  const page = new PlaywrightChatPage(p, cfg);
  await page.submit("hi");
  assert.ok(calls.includes("type:h") && calls.includes("type:i"));
  assert.ok(!calls.includes("fill"));
});

test("waitForTurn pendingPrompt 超时转 BrowserError", async () => {
  const cfg = mkCfg();
  const p: any = {
    url: () => "https://site/chat",
    evaluate: async (fn: any) => {
      if (fn?.name === "observerInit") return undefined;
      if (fn?.name === "waitPromise") return "timeout";
      if (String(fn).includes("latestText")) return { count: 1, latestText: "hello" };
      return undefined;
    },
    locator: () => genericLocator(),
  };
  const page = new PlaywrightChatPage(p, cfg);
  (page as any).pendingPrompt = "prompt";
  await assert.rejects(() => page.waitForTurn(), BrowserError);
});
