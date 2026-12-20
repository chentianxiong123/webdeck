/** CDP 真浏览器连接（移植自 AIweb2mcp core/browser.py；真 Chrome 不注入 stealth 改写指纹）。 */

import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { BrowserConfig } from "./config.ts";
import { BrowserError } from "./errors.ts";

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
    return new CdpSession(browser, context, page);
  }

  async close(): Promise<void> {
    // 浏览器是 connectOverCDP 连上的：close() 只断开连接，不关闭用户浏览器
    await this.browser.close().catch(() => undefined);
  }
}
