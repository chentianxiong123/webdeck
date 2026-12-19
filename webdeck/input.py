"""拟人输入（移植自 AIweb2mcp core/async_driver.py）。

包含：
- _ReentrantLock / input_guard：CDP 鼠标键盘是浏览器级全局状态，跨页面必须串行。
- human_click：CDP 缓动轨迹 + 微抖 + 失败同坐标派发。
- human_type：逐字非匀速、偶发停顿、标点后多停。
- drop_files：合成 DataTransfer 拖拽上传（全平台主路径）。

来源：AIweb2mcp core/async_driver.py（已实测的平台交互模块），只改签名与错误类型。
"""

from __future__ import annotations

import asyncio
import base64
import random
from typing import Any

from .errors import UploadError


class _ReentrantLock:
    """可重入 asyncio 锁：同一 task 内嵌套进入不死锁，跨 task 真互斥。"""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._owner: asyncio.Task | None = None
        self._count = 0

    async def __aenter__(self) -> _ReentrantLock:
        if self._owner is asyncio.current_task():
            self._count += 1
            return self
        await self._lock.acquire()
        self._owner = asyncio.current_task()
        self._count = 1
        return self

    async def __aexit__(self, *exc: object) -> None:
        if self._owner is asyncio.current_task():
            self._count -= 1
            if self._count == 0:
                self._owner = None
                self._lock.release()


_input_lock: _ReentrantLock | None = None


def input_guard() -> _ReentrantLock:
    """惰性创建可重入 input 锁（避免 import 时绑定到别的 event loop）。"""
    global _input_lock
    if _input_lock is None:
        _input_lock = _ReentrantLock()
    return _input_lock


async def human_click(page: Any, box: Any) -> None:
    """拟人点击：CDP 缓动+微抖轨迹（移植自 AIweb2mcp _human_click）。"""
    async with input_guard():
        try:
            await page.bring_to_front()
            bb = await box.bounding_box()
            if not bb:
                await box.click()
                return
            tx = bb["x"] + bb["width"] / 2
            ty = bb["y"] + bb["height"] / 2
            cdp = await page.context.new_cdp_session(page)
            x, y = tx + random.randint(-120, 120), ty + random.randint(-80, 80)
            steps = random.randint(12, 22)
            for i in range(1, steps + 1):
                t = i / steps
                ease = 1 - (1 - t) ** 3
                cx = x + (tx - x) * ease + random.uniform(-1.5, 1.5)
                cy = y + (ty - y) * ease + random.uniform(-1.5, 1.5)
                await cdp.send(
                    "Input.dispatchMouseEvent", {"type": "mouseMoved", "x": cx, "y": cy}
                )
                await asyncio.sleep(random.uniform(0.008, 0.02))
            await cdp.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": tx, "y": ty})
        except Exception:
            pass
        try:
            await box.click(timeout=8000)
        except Exception:
            # Playwright actionability 卡住（祖先 aria-disabled 等）：用 CDP 在同坐标派发
            try:
                await box.scroll_into_view_if_needed(timeout=3000)
                bb = await box.bounding_box()
                if bb:
                    tx = bb["x"] + bb["width"] / 2
                    ty = bb["y"] + bb["height"] / 2
                    cdp = await page.context.new_cdp_session(page)
                    await cdp.send(
                        "Input.dispatchMouseEvent",
                        {"type": "mousePressed", "x": tx, "y": ty, "button": "left", "clickCount": 1},
                    )
                    await asyncio.sleep(random.uniform(0.03, 0.08))
                    await cdp.send(
                        "Input.dispatchMouseEvent",
                        {"type": "mouseReleased", "x": tx, "y": ty, "button": "left", "clickCount": 1},
                    )
            except Exception:
                pass


async def human_type(
    box: Any,
    text: str,
    *,
    delay_min_ms: int = 45,
    delay_max_ms: int = 180,
) -> None:
    """拟人打字：逐字键盘事件 + 自然抖动间隔（移植自 AIweb2mcp _human_type）。"""
    for ch in text:
        await box.press_sequentially(ch, delay=random.randint(delay_min_ms, delay_max_ms))
        r = random.random()
        if r < 0.08:
            await asyncio.sleep(random.uniform(0.25, 0.7))
        elif ch in "，。！？、；：,.!?;:" and random.random() < 0.5:
            await asyncio.sleep(random.uniform(0.12, 0.35))
        elif r < 0.25:
            await asyncio.sleep(random.uniform(0.0, 0.03))


async def drop_files(
    page: Any,
    files: list[tuple[str, bytes, str]],
    *,
    input_selector: str = "",
) -> None:
    """拖拽上传（移植自 AIweb2mcp _drop_files）：合成 DataTransfer 直接 drop。"""
    payload = [
        {"name": n, "mime": m, "b64": base64.b64encode(buf).decode("ascii")}
        for n, buf, m in files
    ]
    r = await page.evaluate(
        """async ([items, inputSel]) => {
          const ce = (inputSel && document.querySelector(inputSel))
            || document.querySelector('[contenteditable="true"], textarea');
          if (!ce) return 'no-input';
          const box = ce.closest('form')
            || document.getElementById('composer')
            || ce.closest('div[class*="rounded"]')
            || ce.parentElement.parentElement.parentElement;
          if (!box) return 'no-dropzone';
          const dt = new DataTransfer();
          for (const it of items) {
            const bin = atob(it.b64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            dt.items.add(new File([bytes], it.name, {type: it.mime}));
          }
          const opts = {bubbles: true, cancelable: true, dataTransfer: dt};
          box.dispatchEvent(new DragEvent('dragenter', opts));
          box.dispatchEvent(new DragEvent('dragover', opts));
          box.dispatchEvent(new DragEvent('drop', opts));
          return 'dropped:' + items.map(i => i.name).join(',');
        }""",
        [payload, input_selector],
    )
    if not str(r).startswith("dropped:"):
        raise UploadError(f"拖拽未落地: {r!r}（无输入容器/无落点）")
