"""聊天页适配：完成判定/读取（AIweb2mcp observer）+ 提交确认（webmcp-coder baseline 策略）。

复用来源：
- 完成判定与提取：webdeck/observer.py（移植自 AIweb2mcp core/async_driver.py）
- 输入：webdeck/input.py（移植自 AIweb2mcp human_click/human_type）
- baseline 快照 + 发送确认 + 重试：webmcp-coder plugins/webmcp-subagent dom-actions.ts
"""

from __future__ import annotations

import asyncio
import hashlib
import time
from dataclasses import dataclass
from typing import Any, Protocol

from .config import BrowserConfig
from .errors import BrowserError, LoginExpiredError, SelectorError
from .input import human_click, human_type, input_guard
from .observer import is_selector_visible, wait_answer


@dataclass(frozen=True)
class Turn:
    key: str
    text: str


class ChatPage(Protocol):
    async def wait_for_turn(self, after_key: str | None = None) -> Turn: ...

    async def submit(self, text: str) -> None: ...


def _turn_key(count: int, text: str) -> str:
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]
    return f"assistant:{count}:{digest}"


_SUBMIT_MAX_ATTEMPTS = 3
_WAIT_SEND_BUTTON_S = 2.5
_WAIT_SUBMIT_CONFIRM_S = 2.5


class PlaywrightChatPage:
    """按配置的选择器驱动真实页面；不含任何站点适配代码。"""

    def __init__(self, page: Any, config: BrowserConfig) -> None:
        self._page = page
        self._config = config
        if not config.assistant_selector and not config.message_list_selector:
            raise BrowserError("browser.assistant_selector / message_list_selector 未配置")
        if not config.input_selector or not config.send_selector:
            raise BrowserError("browser.input_selector / send_selector 未配置")
        self._pending_prompt: str | None = None

    # -- 登录态 ------------------------------------------------------
    def _check_login(self) -> None:
        cfg = self._config
        if cfg.login_url_contains and cfg.login_url_contains in self._page.url:
            raise LoginExpiredError("检测到跳转登录页，登录态已过期")

    async def _logged_out_visible(self) -> bool:
        sel = self._config.logged_out_selector
        if not sel:
            return False
        return await is_selector_visible(self._page, sel)

    # -- 快照（webmcp-coder readLatestResponseSnapshot） -------------
    async def _snapshot(self) -> tuple[int, str]:
        cfg = self._config
        sel = cfg.message_list_selector or cfg.assistant_selector
        try:
            data = await self._page.evaluate(
                """(sel) => {
                    const nodes = [...document.querySelectorAll(sel)];
                    if (!nodes.length) return { count: 0, latestText: '' };
                    const visible = nodes.filter(e => e.offsetWidth > 0 && e.offsetHeight > 0
                        && getComputedStyle(e).display !== 'none'
                        && getComputedStyle(e).visibility !== 'hidden');
                    const pool = visible.length ? visible : nodes;
                    const last = pool[pool.length - 1];
                    const text = (last.innerText ?? last.textContent ?? '').trim();
                    return { count: nodes.length, latestText: text };
                }""",
                sel,
            )
        except Exception:  # noqa: BLE001
            return 0, ""
        return int(data.get("count", 0)), str(data.get("latestText", ""))

    # -- 生成状态 ----------------------------------------------------
    async def _is_generating(self) -> bool:
        return await is_selector_visible(self._page, self._config.generating_selector)

    # -- 发送（webmcp-coder fillPromptAndSubmit 策略 + AIweb2mcp 拟人） --
    async def _count_user_queries(self) -> int:
        sel = self._config.user_message_selector
        if not sel:
            return 0
        try:
            return int(await self._page.locator(sel).count())
        except Exception:  # noqa: BLE001
            return 0

    async def _wait_for_enabled_send(self, timeout: float) -> Any | None:
        deadline = time.monotonic() + timeout
        sel = self._config.send_selector
        while time.monotonic() < deadline:
            button = self._page.locator(sel).first
            try:
                visible = await button.is_visible()
                enabled = await button.is_enabled()
                aria_disabled = await button.get_attribute("aria-disabled")
            except Exception:  # noqa: BLE001
                visible, enabled, aria_disabled = False, False, None
            if visible and enabled and aria_disabled != "true":
                return button
            await asyncio.sleep(0.15)
        return None

    async def _editor_text(self, editor: Any) -> str:
        try:
            return str(
                await editor.evaluate(
                    "el => (el.value ?? el.innerText ?? el.textContent ?? '').trim()"
                )
            )
        except Exception:  # noqa: BLE001
            return ""

    async def _submission_confirmed(
        self,
        editor: Any,
        baseline_query_count: int,
        baseline_response_count: int,
    ) -> bool:
        deadline = time.monotonic() + _WAIT_SUBMIT_CONFIRM_S
        while time.monotonic() < deadline:
            if await self._count_user_queries() > baseline_query_count:
                return True
            if await self._is_generating():
                return True
            count, _ = await self._snapshot()
            if count > baseline_response_count:
                return True
            if (await self._editor_text(editor)) == "":
                return True
            await asyncio.sleep(0.2)
        return False

    async def submit(self, text: str) -> None:
        self._check_login()
        if await self._logged_out_visible():
            raise LoginExpiredError("登录态已失效（出现登录入口）")
        cfg = self._config
        editor = self._page.locator(cfg.input_selector).first
        try:
            await editor.wait_for(state="visible", timeout=15000)
        except Exception as exc:  # noqa: BLE001
            raise BrowserError("找不到聊天输入框") from exc

        baseline_query_count = await self._count_user_queries()
        baseline_response_count, _ = await self._snapshot()

        async with input_guard():
            await human_click(self._page, editor)
            filled = False
            if len(text) <= cfg.typing_max_len:
                try:
                    await human_type(
                        editor,
                        text,
                        delay_min_ms=cfg.typing_delay_min_ms,
                        delay_max_ms=cfg.typing_delay_max_ms,
                    )
                    filled = bool(await self._editor_text(editor))
                except Exception:  # noqa: BLE001
                    filled = False
            if not filled:
                try:
                    await editor.fill(text, timeout=5000)
                    filled = bool(await self._editor_text(editor))
                except Exception:  # noqa: BLE001
                    filled = False
            if not filled:
                try:
                    await self._page.keyboard.press("Control+A")
                except Exception:  # noqa: BLE001
                    pass
                await self._page.keyboard.press("Backspace")
                await self._page.keyboard.insert_text(text)

            for _attempt in range(1, _SUBMIT_MAX_ATTEMPTS + 1):
                button = await self._wait_for_enabled_send(_WAIT_SEND_BUTTON_S)
                if button is not None:
                    await human_click(self._page, button)
                else:
                    try:
                        await editor.click(timeout=2000)
                    except Exception:  # noqa: BLE001
                        pass
                    await self._page.keyboard.press("Enter")
                if await self._submission_confirmed(
                    editor, baseline_query_count, baseline_response_count
                ):
                    self._pending_prompt = text
                    return
        raise BrowserError("未能确认回灌提交生效（输入框/发送按钮状态异常）")

    # -- 等回答 ------------------------------------------------------
    async def wait_for_turn(self, after_key: str | None = None) -> Turn:
        self._check_login()
        if await self._logged_out_visible():
            raise LoginExpiredError("登录态已失效（出现登录入口）")

        if self._pending_prompt is not None:
            prompt = self._pending_prompt
            self._pending_prompt = None
            try:
                text = await wait_answer(self._page, self._config, prompt)
            except TimeoutError as exc:
                raise BrowserError(f"等待回答超时: {exc}") from exc
            count, _ = await self._snapshot()
            return Turn(key=_turn_key(count, text), text=text)

        deadline = time.monotonic() + self._config.turn_timeout_s
        prev_text: str | None = None
        stable = 0
        while time.monotonic() < deadline:
            if await self._is_generating():
                prev_text = None
                stable = 0
            else:
                count, text = await self._snapshot()
                if count > 0 and text:
                    key = _turn_key(count, text)
                    if after_key is None or key != after_key:
                        stable = stable + 1 if text == prev_text else 1
                        prev_text = text
                        if stable >= self._config.stable_rounds:
                            return Turn(key=key, text=text)
                    else:
                        prev_text = None
                        stable = 0
                else:
                    prev_text = None
                    stable = 0
            await asyncio.sleep(self._config.poll_interval_s)
        raise BrowserError("等待回答完成超时")
