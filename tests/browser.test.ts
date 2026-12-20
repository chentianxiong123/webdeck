/** 真浏览器 CDP 入口测试（假 browserType，不连真 Chrome）：选页/不新开 tab/错误/断开。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { CdpSession } from "../src/browser.ts";
import { defaultConfig } from "../src/config.ts";
import { BrowserError } from "../src/errors.ts";

function cfg(over: Record<string, any> = {}) {
  return { ...defaultConfig().browser, ...over };
}

function fakePage(url: string) {
  const context = { initScripts: [] as any[], newPage: async () => { throw new Error("不应新开 tab"); } };
  return { url: () => url, context: () => context, contextRef: context };
}

function fakeBrowser(pageList: any[], opts: { contextsEmpty?: boolean } = {}) {
  let closed = false;
  const ctxs = opts.contextsEmpty ? [] : [{ pages: () => pageList, newPage: async () => { throw new Error("不应新开 tab"); } }];
  return { contexts: () => ctxs, close: async () => { closed = true; }, get closed() { return closed; } };
}

test("CdpSession 按 page_url_contains 选页、不注入 stealth、close 断开", async () => {
  const p1 = fakePage("https://other.example/");
  const p2 = fakePage("https://chat.example/session/1");
  const browser = fakeBrowser([p1, p2]);
  let connectedUrl = "";
  const browserType = { connectOverCDP: async (url: string) => { connectedUrl = url; return browser; } };
  const session = await CdpSession.open(cfg({ cdp_url: "http://127.0.0.1:9222", page_url_contains: "chat.example" }), browserType);
  assert.equal(connectedUrl, "http://127.0.0.1:9222");
  assert.equal(session.page, p2);
  assert.equal(p2.contextRef.initScripts.length, 0);
  await session.close();
  assert.equal(browser.closed, true);
});

test("CdpSession 找不到匹配页/无上下文/连接失败都报 BrowserError 并断开", async () => {
  const p1 = fakePage("https://other.example/");
  const b1 = fakeBrowser([p1]);
  await assert.rejects(
    () => CdpSession.open(cfg({ page_url_contains: "chat.example" }), { connectOverCDP: async () => b1 }),
    BrowserError,
  );
  assert.equal(b1.closed, true);
  const b2 = fakeBrowser([], { contextsEmpty: true });
  await assert.rejects(
    () => CdpSession.open(cfg(), { connectOverCDP: async () => b2 }),
    BrowserError,
  );
  assert.equal(b2.closed, true);
  await assert.rejects(
    () => CdpSession.open(cfg(), { connectOverCDP: async () => { throw new Error("refused"); } }),
    BrowserError,
  );
});

test("openAllPages：发现全部匹配 http 页面、分配给唯一 target id、不新开 tab", async () => {
  const { openAllPages, makeTargetId } = await import("../src/browser.ts");
  const p1 = { url: () => "https://chat.example/a", context: () => ({}) };
  const p2 = { url: () => "https://chat.example/a", context: () => ({}) };
  const p3 = { url: () => "https://other.example/x", context: () => ({}) };
  const p4 = { url: () => "about:blank", context: () => ({}) };
  let closed = false;
  const browser = {
    contexts: () => [{ pages: () => [p1, p2, p3, p4], newPage: async () => { throw new Error("不应新开 tab"); } }],
    close: async () => { closed = true; },
  };
  const group = await openAllPages(cfg({ page_url_contains: "chat.example" }), { connectOverCDP: async () => browser });
  assert.equal(group.pages.length, 2);
  assert.equal(new Set(group.pages.map((x) => x.id)).size, 2);
  assert.ok(group.pages[0].id.includes("chat.example_a"));
  assert.ok(group.pages[1].id.endsWith("#2"));
  await group.close();
  assert.equal(closed, true);
  assert.equal(makeTargetId("https://x/y", new Set()), "x_y");
});

test("openAllPages：无匹配页/连接失败抛 BrowserError 并断开", async () => {
  const { openAllPages } = await import("../src/browser.ts");
  let closed = false;
  const browser = { contexts: () => [{ pages: () => [{ url: () => "about:blank" }] }], close: async () => { closed = true; } };
  await assert.rejects(
    () => openAllPages(cfg({ page_url_contains: "chat.example" }), { connectOverCDP: async () => browser }),
    BrowserError,
  );
  assert.equal(closed, true);
  await assert.rejects(
    () => openAllPages(cfg(), { connectOverCDP: async () => { throw new Error("refused"); } }),
    BrowserError,
  );
});

test("openAllPages 配置 targets：按 target id 固定命名、每页带各自 browser 配置", async () => {
  const { openAllPages } = await import("../src/browser.ts");
  const p1 = { url: () => "https://chat.sensetime.com/", context: () => ({}) };
  const p2 = { url: () => "https://www.doubao.com/chat/1", context: () => ({}) };
  const browser = {
    contexts: () => [{ pages: () => [p1, p2] }],
    close: async () => undefined,
  };
  const cfgA = cfg({ page_url_contains: "chat.sensetime.com", input_selector: "#st", assistant_selector: ".st" });
  const cfgB = cfg({ page_url_contains: "www.doubao.com", input_selector: "#db", assistant_selector: ".db" });
  const group = await openAllPages(cfg(), { connectOverCDP: async () => browser }, [
    { id: "st", browser: cfgA },
    { id: "db", browser: cfgB },
  ]);
  assert.deepEqual(group.pages.map((x) => x.id), ["st", "db"]);
  assert.equal(group.pages[0].page, p1);
  assert.equal(group.pages[0].browser.input_selector, "#st");
  assert.equal(group.pages[1].browser.input_selector, "#db");
  await group.close();
});

test("openAllPages targets：同 target 多页 id 加 #2；页面同时匹配多 target 拒绝；缺页拒绝", async () => {
  const { openAllPages } = await import("../src/browser.ts");
  const p1 = { url: () => "https://a.example/1", context: () => ({}) };
  const p2 = { url: () => "https://a.example/2", context: () => ({}) };
  let closed = false;
  const browser = () => ({
    contexts: () => [{ pages: () => [p1, p2] }],
    close: async () => { closed = true; },
  });
  const cfgA = cfg({ page_url_contains: "a.example" });
  const g = await openAllPages(cfg(), { connectOverCDP: async () => browser() }, [{ id: "a", browser: cfgA }]);
  assert.deepEqual(g.pages.map((x) => x.id), ["a", "a#2"]);
  await g.close();

  closed = false;
  const ambiguousTargets = [
    { id: "one", browser: cfg({ page_url_contains: "a.example" }) },
    { id: "two", browser: cfg({ page_url_contains: "1" }) },
  ];
  await assert.rejects(
    () => openAllPages(cfg(), { connectOverCDP: async () => browser() }, ambiguousTargets),
    /同时匹配多个 target/,
  );
  assert.equal(closed, true);

  // 配置的 target 当前没打开：跳过并记录 missing，不再报错（当天只开某平台也能跑）
  const partial = await openAllPages(cfg(), { connectOverCDP: async () => browser() }, [
    { id: "a", browser: cfgA },
    { id: "x", browser: cfg({ page_url_contains: "nomatch" }) },
  ]);
  assert.deepEqual(partial.pages.map((x) => x.id), ["a", "a#2"]);
  assert.deepEqual(partial.missingTargets, ["x"]);
  await partial.close();

  closed = false;
  await assert.rejects(
    () => openAllPages(cfg(), { connectOverCDP: async () => browser() }, [{ id: "x", browser: cfg({ page_url_contains: "nomatch" }) }]),
    BrowserError,
  );
  assert.equal(closed, true);
});
