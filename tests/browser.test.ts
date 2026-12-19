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
  const context = {
    addInitScript: async (fn: any) => { context.initScripts.push(fn); },
    newPage: async () => { throw new Error("不应新开 tab"); },
    initScripts: [] as any[],
  };
  return {
    url: () => url,
    context: () => context,
    contextRef: context,
  };
}

function fakeBrowser(pageList: any[], opts: { contextsEmpty?: boolean } = {}) {
  let closed = false;
  const ctxs = opts.contextsEmpty ? [] : [{ pages: () => pageList, newPage: async () => { throw new Error("不应新开 tab"); } }];
  return {
    contexts: () => ctxs,
    close: async () => { closed = true; },
    get closed() { return closed; },
  };
}

test("CdpSession 按 page_url_contains 选页、注入 STEALTH、close 断开", async () => {
  const p1 = fakePage("https://other.example/");
  const p2 = fakePage("https://chat.example/session/1");
  const browser = fakeBrowser([p1, p2]);
  let connectedUrl = "";
  const browserType = { connectOverCDP: async (url: string) => { connectedUrl = url; return browser; } };
  const session = await CdpSession.open(cfg({ cdp_url: "http://127.0.0.1:9222", page_url_contains: "chat.example" }), browserType);
  assert.equal(connectedUrl, "http://127.0.0.1:9222");
  assert.equal(session.page, p2);
  assert.equal(p2.contextRef.initScripts.length, 1);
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
