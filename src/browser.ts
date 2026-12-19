/** CDP 真浏览器连接（移植自 AIweb2mcp core/browser.py 的 CDP 分支 + STEALTH）。 */

import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { BrowserConfig } from "./config.ts";
import { BrowserError } from "./errors.ts";

export function stealth(): void {
  const nav: any = navigator;
  Object.defineProperty(nav, "webdriver", { get: () => undefined });
  const _chrome = {
    runtime: {},
    loadTimes: () => ({ startE: 0, startL: 0, endE: 0, onloadT: 0, pageT: 0,
      firstPaint: 0, firstContentfulPaint: 0, firstMeaningfulPaint: 0 }),
    csi: () => ({}),
  };
  Object.defineProperty(window, "chrome", { get: () => _chrome });
  const names = ["PDF Viewer", "Chrome PDF Viewer", "Chromium PDF Viewer",
    "Microsoft Edge PDF Viewer", "WebKit built-in PDF"];
  const arr: any = names.map((n) => ({ name: n, filename: n, description: n, length: 1,
    item: () => null, namedItem: () => null }));
  arr.item = (i: number) => arr[i] || null;
  arr.namedItem = (n: string) => arr.find((p: any) => p.name === n) || null;
  Object.defineProperty(nav, "plugins", { get: () => arr });
  Object.defineProperty(nav, "languages", { get: () => ["zh-CN", "zh"] });
}

export class CdpSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;

  constructor(browser: Browser, context: BrowserContext, page: Page) {
    this.browser = browser;
    this.context = context;
    this.page = page;
  }

  static async open(config: BrowserConfig, browserType: any = chromium): Promise<CdpSession> {
    let browser: Browser;
    try {
      browser = await browserType.connectOverCDP(config.cdp_url);
    } catch (e: any) {
      throw new BrowserError(`连接 CDP 失败（${config.cdp_url}）: ${e?.message || e}`);
    }
    const contexts = browser.contexts();
    if (!contexts.length) {
      await browser.close().catch(() => undefined);
      throw new BrowserError("浏览器没有可用上下文");
    }
    let page: Page | null = null;
    for (const ctx of contexts) {
      for (const candidate of ctx.pages()) {
        if (candidate.url().includes(config.page_url_contains)) {
          page = candidate;
          break;
        }
      }
      if (page) break;
    }
    if (!page) {
      await browser.close().catch(() => undefined);
      throw new BrowserError(
        `未找到 URL 包含 ${JSON.stringify(config.page_url_contains)} 的页面（不会自动新开 tab）`,
      );
    }
    const context = page.context();
    await context.addInitScript(stealth);
    return new CdpSession(browser, context, page);
  }

  async close(): Promise<void> {
    // 浏览器是 connectOverCDP 连上的：close() 只断开连接，不关闭用户浏览器
    await this.browser.close().catch(() => undefined);
  }
}
