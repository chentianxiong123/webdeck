"""CDP 真浏览器连接（移植自 AIweb2mcp core/browser.py 的 CDP 分支 + STEALTH）。

只连用户已有浏览器页面：不新开 tab、不关用户浏览器、只断开 Playwright 连接。
"""

from __future__ import annotations

from playwright.async_api import Browser, BrowserContext, Page, Playwright, async_playwright

from .config import BrowserConfig
from .errors import BrowserError

# 反自动化指纹（与 AIweb2mcp core/browser.py 一致）
STEALTH = """() => {
  Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
  const _chrome = { runtime:{},
    loadTimes: () => ({startE:0,startL:0,endE:0,onloadT:0,pageT:0,
      firstPaint:0,firstContentfulPaint:0,firstMeaningfulPaint:0}),
    csi: () => ({}) };
  Object.defineProperty(window, 'chrome', {get: () => _chrome});
  const _names = ['PDF Viewer','Chrome PDF Viewer','Chromium PDF Viewer',
    'Microsoft Edge PDF Viewer','WebKit built-in PDF'];
  const _arr = _names.map(n => ({name:n, filename:n, description:n, length:1, item:()=>null, namedItem:()=>null}));
  _arr.item = (i) => _arr[i] || null;
  _arr.namedItem = (n) => _arr.find(p => p.name === n) || null;
  Object.defineProperty(navigator, 'plugins', {get: () => _arr});
  Object.defineProperty(navigator, 'languages', {get: () => ['zh-CN','zh']});
}"""


class CdpSession:
    def __init__(
        self,
        pw: Playwright,
        browser: Browser,
        context: BrowserContext,
        page: Page,
    ) -> None:
        self._pw = pw
        self._browser = browser
        self.context = context
        self.page = page

    @classmethod
    async def open(cls, config: BrowserConfig) -> CdpSession:
        pw = await async_playwright().start()
        try:
            browser = await pw.chromium.connect_over_cdp(config.cdp_url)
        except Exception as exc:  # noqa: BLE001
            await pw.stop()
            raise BrowserError(f"连接 CDP 失败（{config.cdp_url}）: {exc}") from exc

        contexts = browser.contexts
        if not contexts:
            await pw.stop()
            raise BrowserError("浏览器没有可用上下文")

        page: Page | None = None
        for ctx in contexts:
            for candidate in ctx.pages:
                if config.page_url_contains in candidate.url:
                    page = candidate
                    break
            if page is not None:
                break
        if page is None:
            await pw.stop()
            raise BrowserError(
                f"未找到 URL 包含 {config.page_url_contains!r} 的页面（不会自动新开 tab）"
            )
        context = page.context
        await context.add_init_script(STEALTH)
        return cls(pw, browser, context, page)

    async def close(self) -> None:
        # 只断开 Playwright 连接，不关闭用户浏览器（同 AIweb2mcp CDP 分支）
        await self._pw.stop()
