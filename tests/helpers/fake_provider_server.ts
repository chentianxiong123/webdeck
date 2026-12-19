// @ts-nocheck
// 机器脚本:起一个假的多协议 LLM 供应商(OpenAI / Anthropic / Codex 兼容)。
// 用途:让各 agent driver 的模型请求全打到它,真模型/真 token 一概不用。
// 命中记录写 JSON(默认 /tmp/fake-provider-hits.json),测试断言"确实命中假供应商"。
import http from 'node:http';
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const port = Number(process.env.FAKE_PORT || 0);
const hitsFile = process.env.FAKE_HITS_FILE || `${tmpdir()}/fake-provider-hits.json`;

function recordHit(name, url) {
  let hits = {};
  try { hits = JSON.parse(readFileSync(hitsFile, 'utf8')); } catch { /* 首次 */ }
  hits[name] = (hits[name] || 0) + 1;
  writeFileSync(hitsFile, JSON.stringify(hits, null, 2));
}

// 各家假回复:回一句稳定的文本,让测试能断言
function fakeReply(model, extra = {}) {
  return `FAKE-REPLY[model=${model || 'x'}${extra.tag ? `,tag=${extra.tag}` : ''}] 1+1=2`;
}

const srv = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    const u = req.url || '';
    let j = {};
    try { j = body ? JSON.parse(body) : {}; } catch { /* ignore */ }
    const model = j.model || j.modelId || 'fake';

    // OpenAI 兼容 /v1/chat/completions
    if (req.method === 'POST' && u.endsWith('/chat/completions')) {
      recordHit('openai', u);
      const text = fakeReply(model, j);
      if (j.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'connection': 'keep-alive' });
        const sse = o => `data: ${JSON.stringify(o)}\n\n`;
        res.write(sse({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', model,
          choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] }));
        res.write(sse({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-fake',
        object: 'chat.completion',
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
      }));
      return;
    }

    // Anthropic /v1/messages (claude 和 dsh 都走它) —— 支持流式(SSE)
    if (req.method === 'POST' && u.includes('/messages')) {
      recordHit('anthropic', u);
      // dsh 的 DeepSeek Messages 走 Anthropic 协议,流式时要收到 message_stop 才正常收尾
      const text = fakeReply(model, j);
      if (j.stream === true) {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          'connection': 'keep-alive',
        });
        const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
        res.write(ev('message_start', { type: 'message_start', message: { id: 'msg-fake', type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 0 } } }));
        res.write(ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
        res.write(ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }));
        res.write(ev('content_block_stop', { type: 'content_block_stop', index: 0 }));
        res.write(ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }));
        res.write(ev('message_stop', { type: 'message_stop' }));
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'msg-fake',
        type: 'message',
        role: 'assistant',
        model,
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 5, output_tokens: 5 },
      }));
      return;
    }

    // Codex /v1/responses (codex-sdk 默认走 responses API, 且要 SSE 流式)
    if (req.method === 'POST' && u.includes('/responses')) {
      recordHit('codex', u);
      // codex wire_api=responses 走 SSE: OpenAI Responses 标准事件序列
      // response.created → output_item.added → output_text.delta → output_text.done → output_item.done → response.completed
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'connection': 'keep-alive',
      });
      const text = fakeReply(model, j);
      const resp = {
        id: 'resp-fake', object: 'response', model,
        output: [{
          type: 'message', id: 'msg-1', role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text, annotations: [] }],
        }],
        usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
      };
      const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
      res.write(ev('response.created', { response: { ...resp, status: 'in_progress', output: [] } }));
      res.write(ev('response.output_item.added', { item: { type: 'message', id: 'msg-1', role: 'assistant', status: 'in_progress', content: [] } }));
      res.write(ev('response.output_text.delta', { item_id: 'msg-1', output_index: 0, content_index: 0, delta: text }));
      res.write(ev('response.output_text.done', { item_id: 'msg-1', output_index: 0, content_index: 0, text }));
      res.write(ev('response.output_item.done', { item: resp.output[0] }));
      res.write(ev('response.completed', { response: resp }));
      res.end();
      return;
    }

    // 模型列表
    if (req.method === 'GET' && u.includes('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-model' }] }));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'not found ' + u } }));
  });
});

await new Promise(r => srv.listen(port, '127.0.0.1', r));
const addr: any = srv.address();
console.log(`FAKE_PROVIDER_READY ${addr.port} ${hitsFile}`);
process.on('SIGTERM', () => { srv.close(); process.exit(0); });
process.on('SIGINT', () => { srv.close(); process.exit(0); });
