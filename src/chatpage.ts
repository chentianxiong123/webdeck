/** 聊天页适配：完成判定/读取（AIweb2mcp observer）+ 提交确认（webmcp-coder baseline 策略）。 */

import crypto from "node:crypto";
import type { BrowserConfig } from "./config.ts";
import { BrowserError, LoginExpiredError } from "./errors.ts";
import { humanClick, humanType, withInputGuard } from "./input.ts";
import { isSelectorVisible, waitAnswer } from "./observer.ts";
import { sleep } from "./waiting.ts";

export interface Turn {
  key: string;
  text: string;
}

export interface ChatPage {
  waitForTurn(afterKey?: string | null): Promise<Turn>;
  submit(text: string): Promise<void>;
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

  constructor(page: any, config: BrowserConfig) {
    this.page = page;
    this.config = config;
    if (!config.assistant_selector && !config.message_list_selector) {
      throw new BrowserError("browser.assistant_selector / message_list_selector 未配置");
    }
    if (!config.input_selector || !config.send_selector) {
      throw new BrowserError("browser.input_selector / send_selector 未配置");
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
              const lang = code.getAttribute("data-language") || (m ? m[1] : "");
              if (!lang) continue;
              const body = (code.innerText ?? code.textContent ?? "").trim();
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
    const deadline = Date.now() + timeoutS * 1000;
    const sel = this.config.send_selector;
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
      return { key: turnKey(count, text), text };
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
            if (stable >= this.config.stable_rounds) return { key, text };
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
