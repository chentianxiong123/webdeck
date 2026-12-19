"""回答完成判定 + 提取（移植自 AIweb2mcp core/async_driver.py + core/driver.py）。

核心是浏览器内 MutationObserver + Promise 的 observer 状态机：
- DOM 真实变化才重算（长上下文不空转）；空闲超时按"有动作就重置"。
- 发送确认用 anchor（本轮 prompt 节点）+ compareDocumentPosition 圈定回答域，
  旧答案/旧卡永不冒充本轮；多轮续接不串轮。
- 验证码优先检测；生成信号可见任一命中；无信号平台走文本稳定轮数。

来源：AIweb2mcp core/async_driver.py（_OBSERVER_INIT_JS / _OBSERVER_TICK_JS /
_WAIT_PROMISE_JS / _generating / _messages_text / _answer_text / wait_answer）。
"""

from __future__ import annotations

import re
import time
from typing import Any

from .config import BrowserConfig
from .errors import CaptchaError, SelectorError

CAPTCHA_SELECTORS = (
    'iframe[src*="captcha" i]',
    'iframe[src*="verify" i]',
    'iframe[src*="geetest" i]',
    '[class*="captcha" i]',
    "text=安全验证",
    "text=拖动滑块",
    "text=请完成验证",
)

_OBSERVER_INIT_JS = r"""([msgSel, genSel, needStable, excludeSel, prompt,
                           captchaCss, captchaTexts, promptNorm, userSel, ansSel, doneText]) => {
  window.__wait_cfg = {msgSel, genSel, needStable, excludeSel, prompt,
                       captchaCss, captchaTexts, promptNorm, userSel, ansSel, doneText};
  window.__wait_state = {last: '', stable: 0, sawGen: false, done: false, sig: '',
                         baselineCount: -1, sawPrompt: false, baselineLast: ''};
}"""

_OBSERVER_TICK_JS = r"""() => {
  const c = window.__wait_cfg, st = window.__wait_state;
  if (!c || !st) return false;
  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  const visible = e => { const s = getComputedStyle(e);
    return s.display !== 'none' && s.visibility !== 'hidden' && e.offsetParent !== null; };
  if (c.captchaCss) {
    for (const e of document.querySelectorAll(c.captchaCss)) {
      if (visible(e)) return 'captcha';
    }
  }
  if (c.captchaTexts && c.captchaTexts.length) {
    const body = norm(document.body ? document.body.innerText : '');
    if (c.captchaTexts.some(t => body.includes(t))) return 'captcha';
  }
  if (!c.msgSel) return false;
  const nodes = [...document.querySelectorAll(c.msgSel)];
  const ansNodes = c.ansSel ? [...document.querySelectorAll(c.ansSel)] : [];
  const visAns = ansNodes.filter(e => e.offsetWidth > 0 && e.offsetHeight > 0
    && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden');
  const countNodes = visAns.length ? visAns : (ansNodes.length ? ansNodes : nodes);
  const normPrompt = s => (s || '').replace(/\s+/g, ' ').trim();
  if (!st.sawPrompt && c.promptNorm) {
    const hit = c.userSel
      ? [...document.querySelectorAll(c.userSel)]
          .find(e => normPrompt(e.innerText) === c.promptNorm)
      : null;
    if (c.userSel) {
      if (!hit) return false;
      st.anchor = hit;
    } else {
      if (!nodes.some(e => normPrompt(e.innerText).includes(c.promptNorm))) return false;
    }
    st.sawPrompt = true;
    st.baselineCount = Math.max(0, countNodes.length - 1);
    st.baselineLast = st.baselineCount > 0
      ? normPrompt(countNodes[st.baselineCount - 1].innerText) : '';
    st.baselineBody = norm(document.body.innerText || '');
    st.stable = 0; st.last = ''; st.sawGen = false;
  }
  if (!st.sawPrompt) return false;
  const anchorPool = c.ansSel ? visAns : (ansNodes.length ? ansNodes : nodes);
  const freshPool = anchorPool.length ? anchorPool : (c.ansSel ? visAns : nodes);
  let fresh = null;
  if (st.anchor) {
    fresh = freshPool.filter(n => (st.anchor.compareDocumentPosition(n) & 4));
    if (!fresh.length) return false;
  } else {
    fresh = freshPool.slice(Math.max(0, st.baselineCount));
  }
  const lastNode = fresh.length ? fresh[fresh.length - 1] : freshPool[freshPool.length - 1];
  let parts = [];
  fresh.forEach(n => {
    const x = n.cloneNode(true);
    if (c.excludeSel) x.querySelectorAll(c.excludeSel).forEach(e => e.remove());
    parts.push(norm(x.innerText));
  });
  const t = parts.join(' | ');
  const lastText = lastNode ? norm((() => { const x = lastNode.cloneNode(true);
    if (c.excludeSel) x.querySelectorAll(c.excludeSel).forEach(e => e.remove());
    return x.innerText; })()) : '';
  if (t && norm(t) === norm(c.prompt)) return false;
  if (!lastText) return false;
  if (c.doneText) {
    const freshJoined = fresh.map(n => norm(n.innerText)).join(' | ');
    if (freshJoined.includes(c.doneText)) { st.done = true; return 'done'; }
  }
  if (/^(思考中|正在思考|正在执行|生成中)/.test(lastText)) { st.stable = 0; st.last = lastText; return false; }
  let gen = false;
  if (c.genSel) {
    for (const e of document.querySelectorAll(c.genSel)) {
      const s = getComputedStyle(e);
      if (s.display !== 'none' && s.visibility !== 'hidden' && e.offsetParent !== null) { gen = true; break; }
    }
  }
  if (gen) { st.sawGen = true; st.stable = 0; st.last = lastText; return false; }
  const isFreshNode = fresh.length > 0;
  const changedSinceBaseline = lastText !== (st.baselineLast || '');
  if (!isFreshNode && !st.sawGen && !changedSinceBaseline) return false;
  if (lastText === st.last && lastText) st.stable++; else { st.stable = 0; st.last = lastText; }
  const need = c.needStable;
  if (lastText && st.stable >= need) st.done = true;
  return st.done ? 'done' : false;
}"""

_WAIT_PROMISE_JS = r"""([timeoutMs, tickSrc, needStable]) => new Promise((resolve) => {
  const c = window.__wait_cfg, st = window.__wait_state;
  if (!c || !st) { resolve('timeout'); return; }
  const tick = eval('(' + tickSrc + ')');
  let debounce = null, quiet = null, finished = false, idleTimer = null;
  const finish = (v) => { if (finished) return; finished = true;
    if (debounce) clearTimeout(debounce);
    if (quiet) clearTimeout(quiet);
    if (idleTimer) clearTimeout(idleTimer);
    obs.disconnect(); resolve(v); };
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => finish('timeout'), timeoutMs);
  };
  const onQuiet = () => {
    let s = false;
    for (let i = 0; i < needStable; i++) { s = tick(); if (s === 'captcha') break; }
    if (s === 'captcha') finish('captcha');
    else if (s === 'done') finish('done');
  };
  const onChange = () => {
    if (debounce) clearTimeout(debounce);
    if (quiet) clearTimeout(quiet);
    const s = tick();
    if (s === 'captcha') { finish('captcha'); return; }
    if (s === 'done') { finish('done'); return; }
    resetIdle();
    debounce = setTimeout(() => {
      quiet = setTimeout(onQuiet, Math.max(120, needStable * 120));
    }, 120);
  };
  const obs = new MutationObserver(onChange);
  obs.observe(document.body || document.documentElement,
              {subtree: true, childList: true, characterData: true});
  onChange();
  resetIdle();
});"""


def normalize(text: str) -> str:
    text = re.sub(r"\s+", " ", text).strip()
    return re.sub(r"[（(]\s*[)）]", "", text).strip()


async def is_selector_visible(page: Any, selector: str) -> bool:
    """任一匹配元素可见（不能只看 .first：常驻隐藏 loading 可能排前面）。"""
    if not selector:
        return False
    try:
        locs = page.locator(selector)
        for i in range(await locs.count()):
            try:
                if await locs.nth(i).is_visible():
                    return True
            except Exception:
                continue
    except Exception:
        return False
    return False


async def messages_text(page: Any, cfg: BrowserConfig) -> str:
    sel = cfg.message_list_selector or cfg.assistant_selector
    if not sel:
        return ""
    els = page.locator(sel)
    n = await els.count()
    if n == 0:
        raise SelectorError(f"消息区选择器配了却没命中: {sel!r}（可能改版了）")
    excludes = list(cfg.exclude_selectors or [])
    txt = ""
    for i in range(n):
        part = await els.nth(i).evaluate(
            "(el, ex) => { const c = el.cloneNode(true); "
            "ex.forEach(s => c.querySelectorAll(s).forEach(n => n.remove())); "
            "return c.innerText; }",
            excludes,
        )
        txt += (part or "") + "\n"
    return normalize(txt)


async def answer_text(page: Any, cfg: BrowserConfig) -> str:
    sel = cfg.assistant_selector
    if not sel:
        return ""
    loc = page.locator(sel)
    try:
        await loc.first.wait_for(state="attached", timeout=3000)
    except Exception:
        pass
    if await loc.count() == 0:
        raise SelectorError(f"结果区选择器配了却没命中: {sel!r}")
    n = await loc.count()
    for i in range(n - 1, -1, -1):
        el = loc.nth(i)
        try:
            if await el.is_visible():
                return normalize(await el.inner_text())
        except Exception:
            continue
    return normalize(await loc.last.inner_text())


def extract_answer(text: str, prompt: str, max_len: int) -> str:
    norm_prompt = normalize(prompt)
    idx = text.find(norm_prompt)
    ans = text[idx + len(norm_prompt) :] if idx >= 0 else text
    ans = ans.strip()
    if len(ans) > max_len:
        ans = ans[:max_len]
    return ans or text


async def wait_answer(
    page: Any,
    cfg: BrowserConfig,
    prompt: str,
    *,
    timeout: float | None = None,
    headless: bool = False,
) -> str:
    """等本轮回答完成并提取（浏览器内 MutationObserver + Promise，Python 零轮询）。"""
    timeout_s = timeout if timeout is not None else cfg.turn_timeout_s
    gen_sel = cfg.generating_selector or ""
    need_stable = cfg.stable_rounds if gen_sel else cfg.fallback_stable_rounds
    captcha_css = ",".join(s for s in CAPTCHA_SELECTORS if not s.startswith("text="))
    captcha_texts = [s[5:] for s in CAPTCHA_SELECTORS if s.startswith("text=")]
    msg_sel = cfg.message_list_selector or cfg.assistant_selector
    ans_sel = cfg.assistant_selector if cfg.message_list_selector else ""
    exclude_sel = ", ".join(cfg.exclude_selectors or [])
    init_args = [
        msg_sel,
        gen_sel,
        need_stable,
        exclude_sel,
        prompt,
        captcha_css,
        captcha_texts,
        normalize(prompt),
        cfg.user_message_selector,
        ans_sel,
        cfg.done_text,
    ]
    await page.evaluate(_OBSERVER_INIT_JS, init_args)
    state = await page.evaluate(_WAIT_PROMISE_JS, [timeout_s * 1000, _OBSERVER_TICK_JS, need_stable])
    if state == "captcha":
        if headless:
            raise CaptchaError("检测到安全验证（headless 模式无法人工通过）")
        state = await page.evaluate(
            _WAIT_PROMISE_JS, [cfg.captcha_wait_s * 1000, _OBSERVER_TICK_JS, need_stable]
        )
        if state == "captcha":
            raise CaptchaError("验证码人工处理超时")
    if state != "done":
        raise TimeoutError(f"等待回答超时（{timeout_s:.0f}s）")
    txt = await messages_text(page, cfg)
    if not txt:
        raise TimeoutError("等待回答超时（回答区为空）")
    direct = await answer_text(page, cfg)
    return (direct or extract_answer(txt, prompt, cfg.answer_max_len))[: cfg.answer_max_len]
