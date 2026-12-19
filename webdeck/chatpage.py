"""聊天页适配：读取本轮回答、等待生成完成、提交回灌文本。"""

from __future__ import annotations

import asyncio
import hashlib
import time
from dataclasses import dataclass
from typing import Protocol

from playwright.async_api import CDPSession, Page

from .config import BrowserConfig
from .errors import BrowserError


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


class PlaywrightChatPage:
    """按配置的选择器驱动页面；不含任何站点适配代码。"""

    def __init__(self, page: Page, cdp: CDPSession, config: BrowserConfig) -> None:
        self._page = page
        self._cdp = cdp
        self._config = config
        if not config.assistant_selector:
            raise BrowserError("browser.assistant_selector 未配置")
        if not config.input_selector or not config.send_selector:
            raise BrowserError("browser.input_selector / send_selector 未配置")

    async def _is_generating(self) -> bool:
        sel = self._config.generating_selector
        if not sel:
            return False
        try:
            return bool(
                await self._page.evaluate(
                    """(sel) => {
                        const el = document.querySelector(sel);
                        if (!el) return false;
                        const s = getComputedStyle(el);
                        return el.getClientRects().length > 0
                            && s.visibility !== 'hidden' && s.display !== 'none';
                    }""",
                    sel,
                )
            )
        except Exception:  # noqa: BLE001 - 页面切换瞬间读不到按未生成处理
            return False

    async def _read_last(self) -> tuple[int, str] | None:
        try:
            data = await self._page.evaluate(
                """(sel) => {
                    const nodes = document.querySelectorAll(sel);
                    if (!nodes.length) return null;
                    const el = nodes[nodes.length - 1];
                    const text = (el.innerText ?? el.textContent ?? '').trim();
                    return { count: nodes.length, text };
                }""",
                self._config.assistant_selector,
            )
        except Exception:  # noqa: BLE001
            return None
        if not data:
            return None
        return int(data["count"]), str(data["text"])

    async def wait_for_turn(self, after_key: str | None = None) -> Turn:
        deadline = time.monotonic() + self._config.turn_timeout_s
        prev_text: str | None = None
        stable = 0
        while time.monotonic() < deadline:
            if await self._is_generating():
                prev_text = None
                stable = 0
            else:
                last = await self._read_last()
                if last is not None:
                    count, text = last
                    if text:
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
                else:
                    prev_text = None
                    stable = 0
            await asyncio.sleep(self._config.poll_interval_s)
        raise BrowserError("等待回答完成超时")

    async def _cdp_click(self, x: float, y: float) -> None:
        await self._cdp.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
        await self._cdp.send(
            "Input.dispatchMouseEvent",
            {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1},
        )
        await self._cdp.send(
            "Input.dispatchMouseEvent",
            {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1},
        )

    async def submit(self, text: str) -> None:
        focused = await self._page.evaluate(
            """(sel) => {
                const el = document.querySelector(sel);
                if (!el) return false;
                el.focus();
                try {
                    if (typeof el.select === 'function') el.select();
                    else {
                        const r = document.createRange();
                        r.selectNodeContents(el);
                        const s = window.getSelection();
                        if (s) { s.removeAllRanges(); s.addRange(r); }
                    }
                } catch (_) {}
                return true;
            }""",
            self._config.input_selector,
        )
        if not focused:
            raise BrowserError("找不到输入框")
        await self._cdp.send("Input.insertText", {"text": text})

        box = await self._page.evaluate(
            """(sel) => {
                const el = document.querySelector(sel);
                if (!el) return null;
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height) return null;
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            }""",
            self._config.send_selector,
        )
        if not box:
            raise BrowserError("找不到发送按钮")
        await self._cdp_click(float(box["x"]), float(box["y"]))
