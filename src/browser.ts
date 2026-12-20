/** CDP 真浏览器连接（移植自 AIweb2mcp core/browser.py；真 Chrome 不注入 stealth 改写指纹）。 */

import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { BrowserConfig } from "./config.ts";
import { BrowserError } from "./errors.ts";
import { makeTargetId, resolveTargetPages } from "./targets.ts";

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

export interface CdpPages {
  browser: Browser;
  pages: Array<{ id: string; page: Page; browser: BrowserConfig }>;
  missingTargets: string[];
  close(): Promise<void>;
}
export { makeTargetId };

/** 一次连接 CDP，发现所有匹配页面（不新开 tab）；每页给稳定可读的 target id。 */
export async function openAllPages(
  config: BrowserConfig,
  browserType: any = chromium,
  targets: Array<{ id: string; browser: BrowserConfig }> = [],
): Promise<CdpPages> {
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
  try {
    const allPages: Page[] = [];
    for (const ctx of contexts) {
      for (const candidate of ctx.pages()) {
        if (/^https?:/i.test(candidate.url())) allPages.push(candidate);
      }
    }
    const { matched, missing } = resolveTargetPages(allPages, config, targets);
    if (!matched.length) {
      const desc = targets.length
        ? `已配置 targets=[${targets.map((t) => `${t.id}:${t.browser.page_url_contains}`).join(", ")}] 但当前没有对应页面`
        : `未找到 URL 包含 ${JSON.stringify(config.page_url_contains)} 的页面`;
      throw new BrowserError(`${desc}（不会自动新开 tab；当前页面: ${allPages.map((p) => p.url()).join(", ") || "无"}）`);
    }
    return {
      browser,
      pages: matched,
      missingTargets: missing,
      close: async () => { await browser.close().catch(() => undefined); },
    };
  } catch (e) {
    await browser.close().catch(() => undefined);
    throw e;
  }
}
