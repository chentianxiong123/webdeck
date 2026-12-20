/** 聊天页适配：完成判定/读取（AIweb2mcp observer）+ 提交确认（webmcp-coder baseline 策略）。 */

import crypto from "node:crypto";
import type { BrowserConfig } from "./config.ts";
import { BrowserError, LoginExpiredError, SessionLostError, SelectorError, WebDeckError } from "./errors.ts";
import { humanClick, humanType, withInputGuard } from "./input.ts";
import { isSelectorVisible, waitAnswer } from "./observer.ts";
import { sleep } from "./waiting.ts";

export interface Turn {
  key: string;
  text: string;
  cid?: string;
  url?: string;
}

export interface ChatPage {
  waitForTurn(afterKey?: string | null): Promise<Turn>;
  submit(text: string): Promise<void>;
  resume?(session: { cid?: string; url?: string }): Promise<void>;
  adoptSession?(cid: string): void;
  /** 回灌提交后等网页把这一轮回复生成完（平台锁持到此刻才释放） */
  waitIdle?(): Promise<void>;
}

function turnKey(count: number, text: string): string {
  const digest = crypto.createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
  return `assistant:${count}:${digest}`;
}

const SUBMIT_MAX_ATTEMPTS = 3;
const WAIT_SEND_BUTTON_S = 2.5;
const WAIT_SUBMIT_CONFIRM_S = 2.5;

export class PlaywrightChatPage implements ChatPage {
  private page: any;
  private config: BrowserConfig;
  private pendingPrompt: string | null = null;
  private expectedCid = "";

  constructor(page: any, config: BrowserConfig) {
    this.page = page;
    this.config = config;
    if (!config.assistant_selector && !config.message_list_selector) {
      throw new BrowserError("browser.assistant_selector / message_list_selector 未配置");
    }
    if (!config.input_selector) {
      throw new BrowserError("browser.input_selector 未配置");
    }
  }

  private checkLogin(): void {
    const cfg = this.config;
    if (cfg.login_url_contains && String(this.page.url()).includes(cfg.login_url_contains)) {
      throw new LoginExpiredError("检测到跳转登录页，登录态已过期");
    }
  }

  private async loggedOutVisible(): Promise<boolean> {
    const sel = this.config.logged_out_selector;
    if (!sel) return false;
    return isSelectorVisible(this.page, sel);
  }

  private async sidebarTitles(): Promise<string[]> {
    const sel = this.config.sidebar_item_selector;
    if (!sel) return [];
    const items = this.page.locator(sel);
    const out: string[] = [];
    const seen = new Set<string>();
    const n = await items.count();
    for (let i = 0; i < Math.min(n, 40); i += 1) {
      try {
        const el = items.nth(i);
        if (!(await el.isVisible())) continue;
        const txt = String(await el.innerText()).trim();
        if (!txt || seen.has(txt)) continue;
        seen.add(txt);
        out.push(txt);
      } catch {
        // 虚拟滚动占位项跳过
      }
    }
    return out;
  }

  private async ensureSidebarOpen(): Promise<void> {
    for (let i = 0; i < 12; i += 1) {
      if ((await this.sidebarTitles()).length) return;
      await sleep(250);
    }
    const points = [[33, 89], [25, 74], [20, 74], [30, 68]] as const;
    for (const [x, y] of points) {
      try {
        await this.page.mouse.click(x, y);
      } catch {
        continue;
      }
      for (let i = 0; i < 10; i += 1) {
        await sleep(250);
        if ((await this.sidebarTitles()).length) return;
      }
    }
    throw new SelectorError("商汤侧边栏没有可见会话标题（无法续接）");
  }

  private async clickedTitle(cid: string): Promise<boolean> {
    await this.ensureSidebarOpen();
    const items = this.page.locator(this.config.sidebar_item_selector);
    const n = await items.count();
    for (let i = 0; i < n; i += 1) {
      const el = items.nth(i);
      try {
        if (!(await el.isVisible())) continue;
        const txt = String(await el.innerText()).trim();
        if (txt && (txt.startsWith(cid) || cid.startsWith(txt) || txt.includes(cid) || cid.includes(txt))) {
          const content = el.locator('[class*="chat-history-item-content"]');
          const target = (await content.count()) ? content.first() : el;
          await humanClick(this.page, target);
          return true;
        }
      } catch {
        // 继续
      }
    }
    return false;
  }

  private async currentCid(): Promise<string> {
    if (this.config.conversation_mode === "title") {
      const sel = this.config.user_message_selector;
      if (!sel) return "";
      const items = this.page.locator(sel);
      if ((await items.count()) === 0) return "";
      return String(await items.first().innerText()).trim();
    }
    const pattern = this.config.conversation_id_pattern;
    if (pattern) {
      try {
        const m = new RegExp(pattern).exec(this.page.url());
        if (m) return m[1] || m[0];
      } catch {
        throw new BrowserError(`conversation_id_pattern 不是合法正则: ${pattern}`);
      }
    }
    return this.page.url();
  }

  async resume(session: { cid?: string; url?: string }): Promise<void> {
    this.checkLogin();
    const cid = String(session.cid || "");
    const url = String(session.url || "");
    if (this.config.conversation_mode === "title") {
      if (!cid) throw new SessionLostError("商汤续接缺少会话标题 cid");
      const current = await this.currentCid();
      if (current && (current === cid || current.startsWith(cid) || cid.startsWith(current))) {
        this.expectedCid = cid;
        return;
      }
      if (!(await this.clickedTitle(cid))) {
        throw new SessionLostError(`商汤侧边栏找不到会话「${cid.slice(0, 40)}」——可能被删/被滚出视野`);
      }
      for (let i = 0; i < 20; i += 1) {
        await sleep(250);
        if (await this.currentCid()) break;
      }
      const got = await this.currentCid();
      if (got && !(got === cid || got.startsWith(cid) || cid.startsWith(got))) {
        throw new SessionLostError(`选会话后标题不一致：期望「${cid.slice(0, 40)}」当前「${got.slice(0, 40)}」`);
      }
      this.expectedCid = cid;
      return;
    }
    if (url) {
      await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    } else if (cid && this.config.conversation_url_fmt) {
      const base = this.config.platforms_data_path ? "" : "";
      void base;
      const target = this.config.conversation_url_fmt.replace("{id}", encodeURIComponent(cid));
      await this.page.goto(target, { waitUntil: "domcontentloaded", timeout: 45000 });
    } else if (!cid && !url) {
      throw new SessionLostError("续接缺少会话 cid/url");
    }
    if (this.config.ready_selector) {
      try {
        await this.page.locator(this.config.ready_selector).first().waitFor({ state: "visible", timeout: 15000 });
      } catch {
        // 页面可能仍可读；下面 currentCid 再校验
      }
    }
    const got = await this.currentCid();
    if (cid && got && got !== cid && !got.includes(cid) && !cid.includes(got)) {
      throw new SessionLostError(`续接校验失败：期望 ${cid.slice(0, 60)} 当前 ${got.slice(0, 60)}`);
    }
    this.expectedCid = cid || got;
  }

  async waitIdle(): Promise<void> {
    const prompt = this.pendingPrompt;
    this.pendingPrompt = null;
    if (prompt !== null) {
      try {
        await waitAnswer(this.page, this.config, prompt);
      } catch (e: any) {
        if (e instanceof WebDeckError) throw e;
        throw new BrowserError(`等待回灌后回复完成失败: ${e?.message || e}`);
      }
    }
  }

  /** 接受当前页面已切换到的会话（同平台手动切会话时由 loop 在确认无歧义后调用）。 */
  adoptSession(cid: string): void {
    if (cid) this.expectedCid = cid;
  }

  private async assertSession(stage: string): Promise<void> {
    if (!this.expectedCid) return;
    const got = await this.currentCid();
    if (!got) return;
    if (got === this.expectedCid || got.startsWith(this.expectedCid) || this.expectedCid.startsWith(got)) return;
    throw new SessionLostError(
      `会话在「${stage}」丢失/串话：期望「${this.expectedCid.slice(0, 40)}」当前「${got.slice(0, 40)}」，拒绝发送`,
    );
  }

  private async turnMeta(): Promise<{ cid?: string; url?: string }> {
    const cid = await this.currentCid().catch(() => "");
    const url = this.config.conversation_mode === "url" ? this.page.url() : "";
    if (cid) this.expectedCid = this.expectedCid || cid;
    return { cid, url };
  }

  async snapshot(): Promise<[number, string]> {
    const cfg = this.config;
    const sel = cfg.message_list_selector || cfg.assistant_selector;
    try {
      const data = await this.page.evaluate(
        ([selector, codeSel]: [string, string]) => {
          const nodes = [...document.querySelectorAll(selector)] as HTMLElement[];
          if (!nodes.length) return { count: 0, latestText: "" };
          const visible = nodes.filter((e) => e.offsetWidth > 0 && e.offsetHeight > 0 &&
            getComputedStyle(e).display !== "none" && getComputedStyle(e).visibility !== "hidden");
          const pool = visible.length ? visible : nodes;
          const last = pool[pool.length - 1];
          const text = (last.innerText ?? last.textContent ?? "").trim();
          const blocks: string[] = [];
          if (codeSel) {
            for (const code of [...last.querySelectorAll(codeSel)] as HTMLElement[]) {
              const m = /language-([\w-]+)/.exec(String(code.className || ""));
              const lang = code.getAttribute("data-language") || (m ? m[1] : "text");
              const body = (code.innerText ?? code.textContent ?? "").trim();
              if (!body) continue;
              blocks.push("```" + lang + "\n" + body + "\n```");
            }
          }
          return { count: nodes.length, latestText: blocks.length ? [text, ...blocks].join("\n\n") : text };
        },
        [sel, cfg.code_block_selector || ""],
      );
      return [Number(data?.count || 0), String(data?.latestText || "")];
    } catch {
      return [0, ""];
    }
  }

  private async isGenerating(): Promise<boolean> {
    return isSelectorVisible(this.page, this.config.generating_selector);
  }

  private async countUserQueries(): Promise<number> {
    const sel = this.config.user_message_selector;
    if (!sel) return 0;
    try {
      return Number(await this.page.locator(sel).count());
    } catch {
      return 0;
    }
  }

  private async waitForEnabledSend(timeoutS: number): Promise<any | null> {
    const sel = this.config.send_selector;
    if (!sel) return null;
    const deadline = Date.now() + timeoutS * 1000;
    while (Date.now() < deadline) {
      const button = this.page.locator(sel).first();
      let visible = false;
      let enabled = false;
      let ariaDisabled: string | null = null;
      try {
        visible = await button.isVisible();
        enabled = await button.isEnabled();
        ariaDisabled = await button.getAttribute("aria-disabled");
      } catch {
        visible = false;
      }
      if (visible && enabled && ariaDisabled !== "true") return button;
      await sleep(150);
    }
    return null;
  }

  private async editorText(editor: any): Promise<string> {
    try {
      return String(
        await editor.evaluate((el: any) => (el.value ?? el.innerText ?? el.textContent ?? "").trim()),
      );
    } catch {
      return "";
    }
  }

  private async submissionConfirmed(
    editor: any,
    baselineQueryCount: number,
    baselineResponseCount: number,
  ): Promise<boolean> {
    const deadline = Date.now() + WAIT_SUBMIT_CONFIRM_S * 1000;
    while (Date.now() < deadline) {
      if ((await this.countUserQueries()) > baselineQueryCount) return true;
      if (await this.isGenerating()) return true;
      const [count] = await this.snapshot();
      if (count > baselineResponseCount) return true;
      if ((await this.editorText(editor)) === "") return true;
      await sleep(200);
    }
    return false;
  }

  async submit(text: string): Promise<void> {
    this.checkLogin();
    if (await this.loggedOutVisible()) throw new LoginExpiredError("登录态已失效（出现登录入口）");
    await this.assertSession("发送前");
    const cfg = this.config;
    const editor = this.page.locator(cfg.input_selector).first();
    try {
      await editor.waitFor({ state: "visible", timeout: 15000 });
    } catch (e: any) {
      throw new BrowserError(`找不到聊天输入框: ${e?.message || e}`);
    }
    const baselineQueryCount = await this.countUserQueries();
    const [baselineResponseCount] = await this.snapshot();

    const submitted = await withInputGuard(async () => {
      await humanClick(this.page, editor);
      let filled = false;
      if (text.length <= cfg.typing_max_len) {
        try {
          await humanType(editor, text, {
            delay_min_ms: cfg.typing_delay_min_ms,
            delay_max_ms: cfg.typing_delay_max_ms,
          });
          filled = Boolean(await this.editorText(editor));
        } catch {
          filled = false;
        }
      }
      if (!filled) {
        try {
          await editor.fill(text, { timeout: 5000 });
          filled = Boolean(await this.editorText(editor));
        } catch {
          filled = false;
        }
      }
      if (!filled) {
        try {
          await this.page.keyboard.press("Control+A");
        } catch {
          // ignore
        }
        await this.page.keyboard.press("Backspace");
        await this.page.keyboard.insertText(text);
      }

      for (let attempt = 1; attempt <= SUBMIT_MAX_ATTEMPTS; attempt += 1) {
        const button = await this.waitForEnabledSend(WAIT_SEND_BUTTON_S);
        if (button) {
          await humanClick(this.page, button);
        } else {
          try {
            await editor.click({ timeout: 2000 });
          } catch {
            // ignore
          }
          await this.page.keyboard.press("Enter");
        }
        if (await this.submissionConfirmed(editor, baselineQueryCount, baselineResponseCount)) {
          this.pendingPrompt = text;
          return true;
        }
      }
      return false;
    });
    if (!submitted) {
      throw new BrowserError("未能确认回灌提交生效（输入框/发送按钮状态异常）");
    }
  }

  async waitForTurn(afterKey?: string | null): Promise<Turn> {
    this.checkLogin();
    if (await this.loggedOutVisible()) throw new LoginExpiredError("登录态已失效（出现登录入口）");

    if (this.pendingPrompt !== null) {
      const prompt = this.pendingPrompt;
      this.pendingPrompt = null;
      let text: string;
      try {
        text = await waitAnswer(this.page, this.config, prompt);
      } catch (e: any) {
        throw new BrowserError(`等待回答超时: ${e?.message || e}`);
      }
      const [count] = await this.snapshot();
      return { key: turnKey(count, text), text, ...(await this.turnMeta()) };
    }

    const deadline = Date.now() + this.config.turn_timeout_s * 1000;
    let prevText: string | null = null;
    let stable = 0;
    while (Date.now() < deadline) {
      if (await this.isGenerating()) {
        prevText = null;
        stable = 0;
      } else {
        const [count, text] = await this.snapshot();
        if (count > 0 && text) {
          const key = turnKey(count, text);
          if (afterKey == null || key !== afterKey) {
            stable = text === prevText ? stable + 1 : 1;
            prevText = text;
            if (stable >= this.config.stable_rounds) return { key, text, ...(await this.turnMeta()) };
          } else {
            prevText = null;
            stable = 0;
          }
        } else {
          prevText = null;
          stable = 0;
        }
      }
      await sleep(this.config.poll_interval_s * 1000);
    }
    throw new BrowserError("等待回答完成超时");
  }
}
