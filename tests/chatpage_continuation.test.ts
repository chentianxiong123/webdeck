/** 商汤式标题续接：mock HTML 页面 + 真 Chrome（不连真实网站）。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";
import { PlaywrightChatPage } from "../src/chatpage.ts";
import { defaultConfig } from "../src/config.ts";
import { SessionLostError } from "../src/errors.ts";

function findChrome(): string | null {
  for (const c of [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"]) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}
const CHROME = findChrome();

const HTML = `<!doctype html><html><body>
<div id="side">
  <div class="chat-history-item"><span class="chat-history-item-content">旧的会话标题</span></div>
  <div class="chat-history-item"><span class="chat-history-item-content">目标标题前缀</span></div>
</div>
<div id="msgs"><div class="user-msg">当前别的会话</div></div>
<div id="inp" contenteditable="true"></div>
<script>
document.querySelectorAll('.chat-history-item-content').forEach(el => {
  el.addEventListener('click', () => {
    document.querySelector('.user-msg').textContent = el.textContent === '目标标题前缀' ? '目标标题前缀-完整内容' : '旧的会话标题完整内容';
  });
});
</script></body></html>`;

function cfg(over: Record<string, any> = {}) {
  const c = defaultConfig().browser;
  return {
    ...c,
    assistant_selector: ".user-msg",
    message_list_selector: ".user-msg",
    user_message_selector: ".user-msg",
    input_selector: "#inp",
    send_selector: "",
    sidebar_item_selector: ".chat-history-item",
    conversation_mode: "title" as const,
    turn_timeout_s: 2,
    ...over,
  };
}

test("标题模式续接：前缀匹配点侧边栏、切回会话；找不到明确报 SessionLostError", { skip: !CHROME, timeout: 30000 }, async () => {
  const browser = await chromium.launch({ executablePath: CHROME!, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    const page = await browser.newPage();
    await page.setContent(HTML);
    const chat = new PlaywrightChatPage(page, cfg());
    await chat.resume({ cid: "目标标题前缀-完整内容" });
    assert.equal((await page.locator(".user-msg").innerText()).trim(), "目标标题前缀-完整内容");
    // 会话串话守卫：切走后 submit 必须拒绝
    await page.locator(".chat-history-item-content").first().click();
    await assert.rejects(() => chat.submit("hi"), SessionLostError);
    // 找不到标题
    await assert.rejects(() => chat.resume({ cid: "不存在的会话" }), SessionLostError);
  } finally {
    await browser.close();
  }
});

test("URL 模式 resume：按保存的 URL 打开并设置 expectedCid", { skip: !CHROME, timeout: 30000 }, async () => {
  const browser = await chromium.launch({ executablePath: CHROME!, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    const page = await browser.newPage();
    const dataUrl = "data:text/html,<div class='user-msg'>x</div><div id='inp' contenteditable='true'></div>";
    await page.setContent("<div class='user-msg'>x</div><div id='inp' contenteditable='true'></div>");
    const c = defaultConfig().browser;
    const chat = new PlaywrightChatPage(page, {
      ...c,
      assistant_selector: ".user-msg",
      message_list_selector: ".user-msg",
      input_selector: "#inp",
      send_selector: "",
      conversation_mode: "url",
      conversation_id_pattern: "",
    });
    await chat.resume({ url: dataUrl, cid: dataUrl });
    assert.ok(page.url().startsWith("data:text/html"));
  } finally {
    await browser.close();
  }
});
