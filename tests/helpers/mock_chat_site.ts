/** 参考 AIweb2mcp tests/mock_llm_site.py 的 mock 聊天网页框架（收口到「扫任务块 / 回灌结果」两件事）。
 *
 * 特点：
 * - 真后端 + 真 DOM 页面：输入/发送/流式生成信号/回答节点都走真实 HTTP + JS；
 * - POST /ask 记录每个请求的起止时间、并发峰值、历史（证明串行/并发）；
 * - 支持可配置延迟、初始消息、按轮次生成下一轮回复（压力测多轮循环）；
 * - 页面结构提供 webdeck 选择器需要的节点：#messages .user-msg / .ai-msg / #input / #send-btn / #loading.typing。
 */

import http from "node:http";
import type { AddressInfo } from "node:net";

export interface MockMessage {
  role: "user" | "ai";
  text: string;
}

export interface AskRecord {
  start: number;
  end: number;
  q: string;
}

export interface MockChatSiteOptions {
  initialMessages?: MockMessage[];
  delayMs?: number;
  reply?: (q: string, index: number) => string | Promise<string>;
  /** true = 把 ```lang 代码块渲染成 <pre><code class="language-lang"> DOM（模拟真实 Markdown 渲染） */
  renderCodeBlocks?: boolean;
}

const HTML_TEMPLATE = String.raw`<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>webdeck-mock</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#111;color:#eee;font:14px/1.5 sans-serif}
#messages{height:60vh;overflow:auto;padding:20px;background:#151515}
.msg{padding:8px 12px;margin:8px 0;border-radius:8px;white-space:pre-wrap;word-break:break-word}
.user-msg{background:#223a55;max-width:85%}
.ai-msg{background:#1c1c20}
.toolbar{color:#666;font-size:11px}
#loading{display:none;padding:8px 20px;color:#9ad}
#composer{display:flex;gap:8px;padding:12px 20px;border-top:1px solid #333}
#input{flex:1;min-height:40px;max-height:160px;overflow:auto;border:1px solid #444;padding:8px;background:#222;color:#eee;white-space:pre-wrap;outline:none}
#send-btn{padding:0 18px;border:0;border-radius:6px;background:#4c7df0;color:#fff;cursor:pointer}
#send-btn[disabled]{background:#555}
</style></head><body>
<div id="messages"></div>
<div id="loading" class="typing">正在思考…</div>
<div id="composer"><div id="input" contenteditable="true"></div><button id="send-btn">↑</button></div>
<script>
const INIT = __INITIAL_MESSAGES__;
const RENDER_CODE = __RENDER_CODE__;
const box = document.getElementById('messages');
const input = document.getElementById('input');
const sendBtn = document.getElementById('send-btn');
const loading = document.getElementById('loading');
function add(role, text) {
  const d = document.createElement('div');
  d.className = 'msg ' + (role === 'user' ? 'user-msg' : 'ai-msg');
  if (role === 'ai' && RENDER_CODE) {
    const re = /\u0060\u0060\u0060([\w-]+)\n([\s\S]*?)\n\u0060\u0060\u0060/g;
    let last = 0;
    let found = false;
    let m;
    while ((m = re.exec(text)) !== null) {
      found = true;
      if (m.index > last) {
        const t = document.createElement('div');
        t.textContent = text.slice(last, m.index);
        d.appendChild(t);
      }
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.className = 'language-' + m[1];
      code.textContent = m[2];
      pre.appendChild(code);
      d.appendChild(pre);
      last = re.lastIndex;
    }
    if (!found) {
      d.textContent = text;
    } else if (last < text.length) {
      const t = document.createElement('div');
      t.textContent = text.slice(last);
      d.appendChild(t);
    }
  } else {
    d.textContent = text;
  }
  box.appendChild(d);
  box.scrollTop = box.scrollHeight;
  return d;
}
INIT.forEach(function(m){ add(m.role, m.text); });
function currentText() {
  return String(input.innerText || input.textContent || '').trim();
}
async function submit() {
  const text = currentText();
  if (!text) return;
  input.textContent = '';
  sendBtn.disabled = true;
  loading.style.display = 'block';
  add('user', text);
  try {
    const res = await fetch('/ask', {
      method: 'POST', headers: {'content-type': 'application/json'},
      body: JSON.stringify({ q: text }),
    });
    const data = await res.json();
    loading.style.display = 'none';
    if (data && typeof data.answer === 'string') add('ai', data.answer);
  } catch (e) {
    loading.style.display = 'none';
    add('ai', 'ERROR: ' + e);
  } finally {
    sendBtn.disabled = false;
  }
}
sendBtn.addEventListener('click', submit);
input.addEventListener('keydown', function(e){
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
});
input.addEventListener('input', function(){ sendBtn.disabled = !currentText(); });
</script></body></html>`;

export class MockChatSite {
  private server: http.Server;
  private messages: MockMessage[];
  private delayMs: number;
  private replyFn: (q: string, index: number) => string | Promise<string>;
  private renderCodeBlocks: boolean;
  private inFlight = 0;
  private maxConcurrent = 0;
  private requests = 0;
  private history: AskRecord[] = [];
  url = "";

  private constructor(opts: MockChatSiteOptions) {
    this.messages = [...(opts.initialMessages || [])];
    this.delayMs = opts.delayMs ?? 0;
    this.replyFn = opts.reply ?? ((q) => `mock回答：${q}`);
    this.renderCodeBlocks = opts.renderCodeBlocks === true;
    this.server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
  }

  static async start(opts: MockChatSiteOptions = {}): Promise<MockChatSite> {
    const site = new MockChatSite(opts);
    await new Promise<void>((resolve) => site.server.listen(0, "127.0.0.1", resolve));
    const addr = site.server.address() as AddressInfo;
    site.url = `http://127.0.0.1:${addr.port}/`;
    return site;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = req.url || "/";
    if (req.method === "POST" && url.startsWith("/ask")) {
      const body = await readBody(req);
      let payload: any = {};
      try {
        payload = JSON.parse(body || "{}");
      } catch {
        payload = {};
      }
      const q = String(payload.q || "");
      const start = Date.now() / 1000;
      this.inFlight += 1;
      this.requests += 1;
      this.maxConcurrent = Math.max(this.maxConcurrent, this.inFlight);
      const rec: AskRecord = { start, end: 0, q };
      const index = this.history.length;
      this.history.push(rec);
      try {
        if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
        const answer = String(await this.replyFn(q, index));
        this.messages.push({ role: "user", text: q });
        this.messages.push({ role: "ai", text: answer });
        rec.end = Date.now() / 1000;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ answer }));
      } catch (e: any) {
        rec.end = Date.now() / 1000;
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: String(e?.message || e) }));
      } finally {
        this.inFlight -= 1;
      }
      return;
    }
    if (req.method === "GET" && url.startsWith("/stats")) {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(this.stats()));
      return;
    }
    if (req.method === "GET" && url.startsWith("/messages")) {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(this.messages));
      return;
    }
    if (req.method === "GET" && (url === "/" || url.startsWith("/?"))) {
      const initJson = JSON.stringify(this.messages).replace(/</g, "\\u003c");
      const html = HTML_TEMPLATE
        .replace("__INITIAL_MESSAGES__", initJson)
        .replace("__RENDER_CODE__", this.renderCodeBlocks ? "true" : "false");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  }

  stats() {
    return {
      requests: this.requests,
      inFlight: this.inFlight,
      maxConcurrent: this.maxConcurrent,
      history: [...this.history],
    };
  }

  messagesSnapshot(): MockMessage[] {
    return [...this.messages];
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => { data += c; });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}
