// 扫描当前页面里的 agentjob / agentresult 块（兼容 Markdown 渲染后的 pre code DOM 与原始围栏文本）
function scanPageBlocks() {
  const blocks = [];
  const seen = new Set();
  const push = (lang, text, source) => {
    const t = String(text || "").trim();
    if (!t || !lang) return;
    const key = lang + "\n" + t;
    if (seen.has(key)) return;
    seen.add(key);
    blocks.push({ lang, text: t, source });
  };

  // 1) DOM: <pre><code class="language-agentjob"> 等
  document.querySelectorAll("pre code, [class*='language-']").forEach((el) => {
    const cls = String(el.className || "");
    const m = /language-([A-Za-z0-9_-]+)/.exec(cls);
    if (m && (m[1] === "agentjob" || m[1] === "agentresult")) {
      push(m[1], el.innerText || el.textContent || "", "dom");
    }
  });

  // 2) 原始文本围栏
  const raw = document.body ? (document.body.innerText || "") : "";
  const re = /```([A-Za-z0-9_-]+)[ \t]*\n([\s\S]*?)\n```/g;
  let mm;
  while ((mm = re.exec(raw)) !== null) {
    if (mm[1] === "agentjob" || mm[1] === "agentresult") push(mm[1], mm[2], "text");
  }
  return blocks;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "webdeck_scan") {
    try {
      const blocks = scanPageBlocks();
      sendResponse({
        ok: true,
        url: location.href,
        title: document.title,
        blocks,
        count: blocks.length,
        ts: Date.now(),
      });
    } catch (e) {
      sendResponse({ ok: false, error: String(e && e.message || e) });
    }
  }
  return true;
});
