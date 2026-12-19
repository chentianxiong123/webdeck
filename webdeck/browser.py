"""CDP 真浏览器连接（只连用户已有页面；不新开 tab、不关用户浏览器）。"""

from __future__ import annotations

from playwright.async_api import Browser, BrowserContext, Page, Playwright, async_playwright

from .config import BrowserConfig
from .errors import BrowserError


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
        return cls(pw, browser, page.context, page)

    async def close(self) -> None:
        # 只断开 Playwright 连接，不关闭用户浏览器
        await self._pw.stop()
