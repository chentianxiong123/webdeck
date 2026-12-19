"""全仓唯一的等待原语（移植自 AIweb2mcp core/waiting.py）。

- wait_until：事件驱动等待；谓词抛异常视为尚未就绪；超时明确抛 TimeoutError。
- settle：只用于 UI 过渡等待，不用于等业务完成。
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from typing import Any

POLL_DELAY = 0.5


async def wait_until(
    predicate: Callable[[], Awaitable[bool]],
    *,
    timeout: float = 30.0,
    stage: str = "",
    poll_delay: float = POLL_DELAY,
) -> None:
    deadline = time.monotonic() + timeout
    while True:
        try:
            if await predicate():
                return
        except Exception:
            pass
        if time.monotonic() >= deadline:
            raise TimeoutError(f"等待超时（{stage or '未命名等待'}，{timeout:.0f}s）")
        await asyncio.sleep(poll_delay)


async def settle(page: Any, ms: int) -> None:
    await page.wait_for_timeout(ms)
