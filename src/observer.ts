/** 回答完成判定 + 提取（移植自 AIweb2mcp core/async_driver.py + core/driver.py）。 */

import type { BrowserConfig } from "./config.ts";
import { CaptchaError, SelectorError } from "./errors.ts";

export const CAPTCHA_SELECTORS = [
  'iframe[src*="captcha" i]',
  'iframe[src*="verify" i]',
  'iframe[src*="geetest" i]',
  '[class*="captcha" i]',
  "text=安全验证",
  "text=拖动滑块",
  "text=请完成验证",
];

function observerInit(cfg: any): void {
  (window as any).__wait_cfg = cfg;
  (window as any).__wait_state = {
    last: "", stable: 0, sawGen: false, done: false, sig: "",
    baselineCount: -1, sawPrompt: false, baselineLast: "",
  };
}

function observerTick(): string | boolean {
  const c = (window as any).__wait_cfg;
  const st = (window as any).__wait_state;
  if (!c || !st) return false;
  const norm = (s: any) => (s || "").replace(/\s+/g, " ").trim();
  const visible = (e: any) => {
    const s = getComputedStyle(e);
    return s.display !== "none" && s.visibility !== "hidden" && e.offsetParent !== null;
  };
  if (c.captchaCss) {
    for (const e of Array.from(document.querySelectorAll(c.captchaCss))) {
      if (visible(e)) return "captcha";
    }
  }
  if (c.captchaTexts && c.captchaTexts.length) {
    const body = norm(document.body ? document.body.innerText : "");
    if (c.captchaTexts.some((t: string) => body.includes(t))) return "captcha";
  }
  if (!c.msgSel) return false;
  const nodes = [...document.querySelectorAll(c.msgSel)] as HTMLElement[];
  const ansNodes = c.ansSel ? ([...document.querySelectorAll(c.ansSel)] as HTMLElement[]) : [];
  const visAns = ansNodes.filter((e) => e.offsetWidth > 0 && e.offsetHeight > 0 &&
    getComputedStyle(e).display !== "none" && getComputedStyle(e).visibility !== "hidden");
  const countNodes = visAns.length ? visAns : (ansNodes.length ? ansNodes : nodes);
  const normPrompt = (s: any) => (s || "").replace(/\s+/g, " ").trim();
  if (!st.sawPrompt && c.promptNorm) {
    const hit = c.userSel
      ? ([...document.querySelectorAll(c.userSel)] as HTMLElement[]).find(
          (e) => normPrompt(e.innerText) === c.promptNorm,
        )
      : null;
    if (c.userSel) {
      if (!hit) return false;
      st.anchor = hit;
    } else if (!nodes.some((e) => normPrompt(e.innerText).includes(c.promptNorm))) {
      return false;
    }
    st.sawPrompt = true;
    st.baselineCount = Math.max(0, countNodes.length - 1);
    st.baselineLast = st.baselineCount > 0 ? normPrompt(countNodes[st.baselineCount - 1].innerText) : "";
    st.baselineBody = norm(document.body.innerText || "");
    st.stable = 0; st.last = ""; st.sawGen = false;
  }
  if (!st.sawPrompt) return false;
  const anchorPool = c.ansSel ? visAns : (ansNodes.length ? ansNodes : nodes);
  const freshPool = anchorPool.length ? anchorPool : (c.ansSel ? visAns : nodes);
  let fresh: HTMLElement[];
  if (st.anchor) {
    fresh = freshPool.filter((n) => (st.anchor.compareDocumentPosition(n) & 4) !== 0);
    if (!fresh.length) return false;
  } else {
    fresh = freshPool.slice(Math.max(0, st.baselineCount));
  }
  const lastNode = fresh.length ? fresh[fresh.length - 1] : freshPool[freshPool.length - 1];
  const parts: string[] = [];
  fresh.forEach((n) => {
    const x = n.cloneNode(true) as HTMLElement;
    if (c.excludeSel) x.querySelectorAll(c.excludeSel).forEach((e) => e.remove());
    parts.push(norm(x.innerText));
  });
  const t = parts.join(" | ");
  const lastText = lastNode
    ? norm(((x: HTMLElement) => {
        if (c.excludeSel) x.querySelectorAll(c.excludeSel).forEach((e) => e.remove());
        return x.innerText;
      })(lastNode.cloneNode(true) as HTMLElement))
    : "";
  if (t && norm(t) === norm(c.prompt)) return false;
  if (!lastText) return false;
  if (c.doneText) {
    const freshJoined = fresh.map((n) => norm(n.innerText)).join(" | ");
    if (freshJoined.includes(c.doneText)) { st.done = true; return "done"; }
  }
  if (/^(思考中|正在思考|正在执行|生成中)/.test(lastText)) {
    st.stable = 0; st.last = lastText; return false;
  }
  let gen = false;
  if (c.genSel) {
    for (const e of Array.from(document.querySelectorAll(c.genSel))) {
      const s = getComputedStyle(e);
      if (s.display !== "none" && s.visibility !== "hidden" && (e as any).offsetParent !== null) {
        gen = true; break;
      }
    }
  }
  if (gen) { st.sawGen = true; st.stable = 0; st.last = lastText; return false; }
  const isFreshNode = fresh.length > 0;
  const changedSinceBaseline = lastText !== (st.baselineLast || "");
  if (!isFreshNode && !st.sawGen && !changedSinceBaseline) return false;
  if (lastText === st.last && lastText) st.stable += 1;
  else { st.stable = 0; st.last = lastText; }
  const need = c.needStable;
  if (lastText && st.stable >= need) st.done = true;
  return st.done ? "done" : false;
}

function waitPromise(opts: { timeoutMs: number; tickSrc: string; needStable: number }): Promise<string> {
  return new Promise((resolve) => {
    const { timeoutMs, tickSrc, needStable } = opts;
    const c = (window as any).__wait_cfg;
    const st = (window as any).__wait_state;
    if (!c || !st) { resolve("timeout"); return; }
    const tick = new Function(`return (${tickSrc})`)();
    let debounce: any = null;
    let quiet: any = null;
    let idleTimer: any = null;
    let finished = false;
    const finish = (v: string) => {
      if (finished) return;
      finished = true;
      if (debounce) clearTimeout(debounce);
      if (quiet) clearTimeout(quiet);
      if (idleTimer) clearTimeout(idleTimer);
      obs.disconnect();
      resolve(v);
    };
    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => finish("timeout"), timeoutMs);
    };
    const onQuiet = () => {
      let s: any = false;
      for (let i = 0; i < needStable; i += 1) {
        s = tick();
        if (s === "captcha") break;
      }
      if (s === "captcha") finish("captcha");
      else if (s === "done") finish("done");
    };
    const onChange = () => {
      if (debounce) clearTimeout(debounce);
      if (quiet) clearTimeout(quiet);
      const s = tick();
      if (s === "captcha") { finish("captcha"); return; }
      if (s === "done") { finish("done"); return; }
      resetIdle();
      debounce = setTimeout(() => {
        quiet = setTimeout(onQuiet, Math.max(120, needStable * 120));
      }, 120);
    };
    const obs = new MutationObserver(onChange);
    obs.observe(document.body || document.documentElement, { subtree: true, childList: true, characterData: true });
    onChange();
    resetIdle();
  });
}

export function normalize(text: string): string {
  return String(text || "").replace(/\s+/g, " ").trim().replace(/[（(]\s*[)）]/g, "").trim();
}

export async function isSelectorVisible(page: any, selector: string): Promise<boolean> {
  if (!selector) return false;
  try {
    const locs = page.locator(selector);
    const count = await locs.count();
    for (let i = 0; i < count; i += 1) {
      try {
        if (await locs.nth(i).isVisible()) return true;
      } catch {
        // 继续下一个
      }
    }
  } catch {
    return false;
  }
  return false;
}

export async function messagesText(page: any, cfg: BrowserConfig): Promise<string> {
  const sel = cfg.message_list_selector || cfg.assistant_selector;
  if (!sel) return "";
  const els = page.locator(sel);
  const n = await els.count();
  if (n === 0) throw new SelectorError(`消息区选择器配了却没命中: ${JSON.stringify(sel)}（可能改版了）`);
  const excludes = cfg.exclude_selectors || [];
  let txt = "";
  for (let i = 0; i < n; i += 1) {
    const part = await els.nth(i).evaluate(
      (el: HTMLElement, ex: string[]) => {
        const c = el.cloneNode(true) as HTMLElement;
        ex.forEach((s) => c.querySelectorAll(s).forEach((node) => node.remove()));
        return c.innerText;
      },
      excludes,
    );
    txt += `${part || ""}\n`;
  }
  return txt.trim();
}

async function elementTextWithBlocks(node: any, selector: string): Promise<string> {
  const blocks: string[] = [];
  if (selector) {
    for (const code of [...node.querySelectorAll(selector)] as HTMLElement[]) {
      const cls = String(code.className || "");
      const m = /language-([\w-]+)/.exec(cls);
      const lang = code.getAttribute("data-language") || (m ? m[1] : "text");
      const body = String(code.innerText ?? code.textContent ?? "").trim();
      if (!body) continue;
      blocks.push("```" + lang + "\n" + body + "\n```");
    }
  }
  const text = String(node.innerText ?? node.textContent ?? "").trim();
  return blocks.length ? [text, ...blocks].join("\n\n") : text;
}

export async function readElementWithBlocks(el: any, codeBlockSelector: string): Promise<string> {
  if (typeof el.evaluate === "function") {
    try {
      const out = await el.evaluate(elementTextWithBlocks, codeBlockSelector);
      return String(out ?? "").trim();
    } catch {
      // fall through to innerText
    }
  }
  const text = await el.innerText();
  return String(text ?? "").trim();
}
export async function answerText(page: any, cfg: BrowserConfig): Promise<string> {
  const sel = cfg.assistant_selector;
  if (!sel) return "";
  const loc = page.locator(sel);
  try {
    await loc.first.waitFor({ state: "attached", timeout: 3000 });
  } catch {
    // 等不到就按 count 判断
  }
  if ((await loc.count()) === 0) throw new SelectorError(`结果区选择器配了却没命中: ${JSON.stringify(sel)}`);
  const n = await loc.count();
  for (let i = n - 1; i >= 0; i -= 1) {
    const el = loc.nth(i);
    try {
      if (await el.isVisible()) return await readElementWithBlocks(el, cfg.code_block_selector);
    } catch {
      // 继续前一个
    }
  }
  return readElementWithBlocks(loc.last(), cfg.code_block_selector);
}

export function extractAnswer(text: string, prompt: string, maxLen: number): string {
  const normPrompt = normalize(prompt);
  const idx = text.indexOf(normPrompt);
  let ans = (idx >= 0 ? text.slice(idx + normPrompt.length) : text).trim();
  if (ans.length > maxLen) ans = ans.slice(0, maxLen);
  return ans || text;
}

export async function waitAnswer(
  page: any,
  cfg: BrowserConfig,
  prompt: string,
  opts: { timeout?: number; headless?: boolean } = {},
): Promise<string> {
  const timeoutS = opts.timeout ?? cfg.turn_timeout_s;
  const genSel = cfg.generating_selector || "";
  const needStable = genSel ? cfg.stable_rounds : cfg.fallback_stable_rounds;
  const captchaCss = CAPTCHA_SELECTORS.filter((s) => !s.startsWith("text=")).join(",");
  const captchaTexts = CAPTCHA_SELECTORS.filter((s) => s.startsWith("text=")).map((s) => s.slice(5));
  const msgSel = cfg.message_list_selector || cfg.assistant_selector;
  const ansSel = cfg.message_list_selector ? cfg.assistant_selector : "";
  const initArgs = {
    msgSel,
    genSel,
    needStable,
    excludeSel: (cfg.exclude_selectors || []).join(", "),
    prompt,
    captchaCss,
    captchaTexts,
    promptNorm: normalize(prompt),
    userSel: cfg.user_message_selector,
    ansSel,
    doneText: cfg.done_text,
  };
  await page.evaluate(observerInit, initArgs);
  let state: string = await page.evaluate(waitPromise, {
    timeoutMs: timeoutS * 1000,
    tickSrc: observerTick.toString(),
    needStable,
  });
  if (state === "captcha") {
    if (opts.headless) throw new CaptchaError("检测到安全验证（headless 模式无法人工通过）");
    state = await page.evaluate(waitPromise, {
      timeoutMs: cfg.captcha_wait_s * 1000,
      tickSrc: observerTick.toString(),
      needStable,
    });
    if (state === "captcha") throw new CaptchaError("验证码人工处理超时");
  }
  if (state !== "done") throw new Error(`等待回答超时（${timeoutS.toFixed(0)}s）`);
  const txt = await messagesText(page, cfg);
  if (!txt) throw new Error("等待回答超时（回答区为空）");
  const direct = await answerText(page, cfg);
  return (direct || extractAnswer(txt, prompt, cfg.answer_max_len)).slice(0, cfg.answer_max_len);
}
