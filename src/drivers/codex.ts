// @ts-nocheck
// Codex 驱动 —— 直连官方 app-server(`codex app-server --listen stdio://`,JSON-RPC)。
// 为什么不用 @openai/codex-sdk 的 Thread.run():那是 exec 子进程薄壳(每次 run 都 spawn
// 新的 `codex exec resume <threadId>`),并发第二轮必撞单写者锁(-32600 already has an
// active writer),且没有任何续轮/steer API。app-server 协议层有正经续轮:
//   - 空闲时 turn/start 起新一轮;
//   - 在飞时 turn/steer(threadId + expectedTurnId + input)把消息追加进当前 turn,
//     模型在下一步看到,不打断当前工具调用、不新建 turn;
//   - turn/completed 通知带本轮 items,agent_message 即本轮回复。
// 2026-12-16 沙箱实测:turn/start 在飞(8s 慢响应)时 turn/steer 返回 {turnId} 成功,
// 同一连接后续 turn/completed 正常结束。跨进程仍受 core 单写者锁约束(设计如此)。
// 注意:@openai/codex-sdk 不再被本驱动使用(package.json 依赖保留仅供版本绑定核查);
// codex 二进制解析:CODEX_BIN > node_modules/@openai/codex(bin/codex.js)> PATH。
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { normalizeModel } from './index.ts';
import { codexSandbox } from './isolation.ts';
import { writeFileAtomic } from './atomic.ts';

// codex 二进制解析(与 dsh 驱动同款优先级):
//   CODEX_BIN env > 本地 node_modules 的 @openai/codex > PATH 上的 codex。
function resolveCodexBin() {
  if (process.env.CODEX_BIN) return process.env.CODEX_BIN;
  try {
    return createRequire(import.meta.url).resolve('@openai/codex/bin/codex.js');
  } catch { /* fall through */ }
  return 'codex';
}

// Codex rollout 根目录:默认 ~/.codex/sessions;设 WEBDECK_CODEX_HOME 隔离(测试用)。
function codexSessionsRoot() {
  return process.env.WEBDECK_CODEX_HOME
    ? join(process.env.WEBDECK_CODEX_HOME, 'sessions')
    : join(homedir(), '.codex', 'sessions');
}

/** 读 Codex 的磁盘 rollout transcript(~/.codex/sessions 下的 rollout-*.jsonl)最后 n 条消息。纯读,零留痕。 */
async function readTranscript(threadId, n) {
  if (!threadId) return [];
  const root = codexSessionsRoot();
  // 按日期分目录，递归找含 threadId 的 rollout 文件
  const files = await (async () => {
    const out = [];
    async function walk(dir, depth) {
      if (depth > 4) return;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const p = join(dir, e.name);
        if (e.isDirectory()) await walk(p, depth + 1);
        else if (e.name.endsWith('.jsonl')) out.push(p);
      }
    }
    await walk(root, 0);
    return out;
  })();
  const hit = files.find((f) => f.includes(threadId));
  if (!hit) return [];
  let raw;
  try { raw = await readFile(hit, 'utf8'); } catch { return []; }
  const msgs = [];
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let d;
    try { d = JSON.parse(s); } catch { continue; }
    if (d.type !== 'response_item') continue;
    const p = d.payload || {};
    if (p.type !== 'message') continue;
    msgs.push({ role: p.role, content: p.content, id: p.id, timestamp: d.timestamp });
  }
  return n > 0 ? msgs.slice(-n) : msgs;
}

/**
 * 读 Codex 会话里实际在用的模型（turn_context payload 里的 model 字段）。
 * 这是"原会话自带的模型"的权威来源。
 * @param {string|undefined} threadId
 */
async function readSessionModel(threadId) {
  if (!threadId) return null;
  const root = codexSessionsRoot();
  const files = await (async () => {
    const out = [];
    async function walk(dir, depth) {
      if (depth > 4) return;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const p = join(dir, e.name);
        if (e.isDirectory()) await walk(p, depth + 1);
        else if (e.name.endsWith('.jsonl')) out.push(p);
      }
    }
    await walk(root, 0);
    return out;
  })();
  const hit = files.find((f) => f.includes(threadId));
  if (!hit) return [];
  let raw;
  try { raw = await readFile(hit, 'utf8'); } catch { return null; }
  let found = null;
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let d;
    try { d = JSON.parse(s); } catch { continue; }
    const p = d.payload || {};
    if (d.type === 'turn_context' && p.model) found = { provider: 'openai', id: p.model };
  }
  return found;
}

/**
 * 渲染 Codex 的 provider 段(纯函数, 可测)。
 * wire_api 固定 responses —— Codex 官方已移除 chat(见 discussions/7782)。
 */
export function renderCodexProvider({ provider, baseUrl, apiKey, headers } = {}) {
  if (!provider || !baseUrl) return [];
  return [
    `model_provider = "${provider}"`,
    `[model_providers.${provider}]`,
    `name = "${provider}"`,
    `base_url = "${baseUrl}"`,
    `wire_api = "responses"`,
    `requires_openai_auth = false`,
    ...(apiKey ? [`experimental_bearer_token = "${apiKey}"`] : []),
    ...(headers && Object.keys(headers).length
      ? [`http_headers = { ${Object.entries(headers).map(([k, v]) => `"${k}" = "${v}"`).join(', ')} }`]
      : []),
  ];
}

/** @type {import('./index.ts').Driver} */
export default {
  name: 'codex',

  async create({ cwd, model, baseUrl, apiKey, provider, api, headers, env, sandbox, permissions, sandboxOpts } = {}) {
    // 配置完全隔离(用户设计 2026-12-17): 永远用我们自己的 CODEX_HOME,
    // 绝不写用户真 ~/.codex/config.toml。凭据 auth.json 与线程存储 sessions 继承(见 isolation.js)。
    const codexHome = env?.CODEX_HOME
      || (sandbox ? codexSandbox(sandbox, sandboxOpts) : (process.env.CODEX_HOME || join(homedir(), '.codex')));
    await mkdir(codexHome, { recursive: true });
    const codexCfg = join(codexHome, 'config.toml');
    // 权限自己配(官方 SDK 的 SandboxMode / ApprovalMode):
    //   WEBDECK_CODEX_SANDBOX: read-only | workspace-write | danger-full-access(默认 workspace-write)
    //   WEBDECK_CODEX_APPROVAL: never | on-request | on-failure | untrusted(默认 never)
    const perm = permissions || {};
    const sandboxMode = perm.sandboxMode || process.env.WEBDECK_CODEX_SANDBOX || 'workspace-write';
    const approvalPolicy = perm.approvalPolicy || process.env.WEBDECK_CODEX_APPROVAL || 'never';
    const lines = [
      ...(model ? [`model = "${model}"`] : []),
      `approval_policy = "${approvalPolicy}"`,
      `sandbox_mode = "${sandboxMode}"`,
    ];
    if (provider && baseUrl) {
      // 假供应商/自定义 endpoint: 写我们自己的 [model_providers.<provider>]
      // 注意: Codex 官方已移除 wire_api="chat"(只支持 responses), 见 codex discussions/7782。
      if (api && api !== 'openai-responses') {
        throw new Error(`codex 供应商 "${provider}" 的 api="${api}" 不支持: Codex 只支持 openai-responses(wire_api="chat" 已被官方移除)`);
      }
      lines.push(...renderCodexProvider({ provider, baseUrl, apiKey, headers }));
    }
    // 原子写 + 含密钥 → 0600
    await writeFileAtomic(codexCfg, lines.join('\n') + '\n', { private: true });
    env = { ...(env || {}), CODEX_HOME: codexHome };
    const childEnv = env ? { ...process.env, ...env } : process.env;
    const bin = resolveCodexBin();
    const isJs = bin.endsWith('.js');
    const child = spawn(isJs ? process.execPath : bin,
      [...(isJs ? [bin] : []), 'app-server', '--listen', 'stdio://'],
      { cwd: cwd || process.cwd(), env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    const session = {
      __kind: 'codex-app-server',
      child,
      cwd: cwd || process.cwd(),
      model: model || undefined,
      threadId: null,
      activeTurnId: null,
      __modelSource: model ? 'pin' : 'default',
      __requestedModel: model ?? null,
      _nextId: 1,
      _pending: new Map(),
      _turnWaiters: new Map(), // turnId -> Set<resolve>
      _turnReplies: new Map(), // turnId -> string(本轮 agent_message 累积)
      _finishedTurns: new Set(), // 已收到 turn/completed 但还没人 wait 的 turn(防通知先于应答丢失)
      _buf: '',
      _stderrTail: '',
    };
    child.stderr.on('data', (d) => { session._stderrTail = (session._stderrTail + String(d)).slice(-4000); });
    child.stdout.on('data', (d) => onAppServerData(session, d));
    child.on('exit', (code, signal) => {
      const err = new Error(`codex app-server exited (${code ?? signal}): ${session._stderrTail.slice(-500)}`);
      for (const [, p] of session._pending) p.reject(err);
      session._pending.clear();
      for (const [, ws] of session._turnWaiters) for (const w of ws) w.reject(err);
      session._turnWaiters.clear();
    });
    await rpc(session, 'initialize', {
      clientInfo: { name: 'webdeck', version: '1.0' },
      capabilities: {},
    });
    notify(session, 'initialized', {});
    const started = await rpc(session, 'thread/start', {
      cwd: session.cwd,
      ...(model ? { model } : {}),
    });
    const threadId = started?.result?.thread?.id || started?.result?.threadId;
    if (!threadId) throw new Error(`thread/start 未返回 thread id: ${JSON.stringify(started).slice(0, 300)}`);
    session.threadId = threadId;
    session.id = threadId;
    return session;
  },

  // 取内部会话 id(app-server threadId)。
  captureSessionId(session) { return session?.threadId ?? session?.id ?? null; },

  async drive(session, text) {
    // 忙(有活跃 turn)时走官方续轮 turn/steer——不新建子进程、不撞单写者锁;
    // 空闲时 turn/start 起下一轮。两条路返回的都是「本轮最终 agent_message」:
    // steer 的回复在当前 turn 完成后到达,本轮 drive 等的是同一个 turn/completed。
    const input = [{ type: 'text', text: String(text ?? '') }];
    if (session.activeTurnId) {
      // waiter 先注册:steer 的回复可能在 RPC 应答前就到(item/completed 先行)
      const busyTurnId = session.activeTurnId;
      const replyPromise = waitTurnReply(session, busyTurnId);
      const steer = await rpc(session, 'turn/steer', {
        threadId: session.threadId,
        expectedTurnId: session.activeTurnId,
        input,
      });
      if (steer?.error) {
        // expectedTurnId 已过期(turn 恰好结束): 落回 turn/start 起新一轮,不丢消息。
        if (!/expectedTurnId|no active turn|mismatch/i.test(JSON.stringify(steer.error))) {
          throw new Error(`turn/steer failed: ${JSON.stringify(steer.error)}`);
        }
      } else {
        return replyPromise;
      }
    }
    // waiter 必须在 RPC 返回前就注册:turn/completed 通知可能比应答先到(假/真 server 均可)。
    // 先用占位 turnId 等不到——改用「未来 turnId」先行注册的办法:turn/start 应答带回
    // 真 turnId 后立刻把 waiter 迁过去。窗口内到达的完成通知由 handleAppServerMessage
    // 的 _turnReplies/_pendingTurns 兜底(见下)。
    const started = await rpc(session, 'turn/start', {
      threadId: session.threadId,
      cwd: session.cwd,
      input,
    });
    if (started?.error) throw new Error(`turn/start failed: ${JSON.stringify(started.error)}`);
    const turnId = started?.result?.turn?.id;
    if (!turnId) throw new Error(`turn/start 未返回 turn id: ${JSON.stringify(started).slice(0, 300)}`);
    session.activeTurnId = turnId;
    if (session._finishedTurns?.has(turnId)) {
      session._finishedTurns.delete(turnId);
      return session._turnReplies.get(turnId) || '';
    }
    return waitTurnReply(session, turnId);
  },

  async history(thread, n = 20) {
    // 磁盘 rollout transcript,纯读,零留痕
    const threadId = thread?.threadId ?? thread?.id ?? null;
    return readTranscript(threadId, n);
  },

  async describeModel(thread) {
    // 实际在用的模型：thread 的 model；否则从 rollout 的 turn_context 读（沿用原会话）
    const live = thread?.model ?? thread?.__requestedModel;
    if (live) {
      return normalizeModel({ provider: 'openai', id: live, source: thread?.__modelSource ?? 'default' });
    }
    const inherited = await readSessionModel(thread?.id ?? thread?.threadId ?? null);
    if (inherited) return normalizeModel({ ...inherited, source: 'inherited' });
    return null;
  },

  async dispose(session) {
    // 关 app-server 子进程(thread 本身持久化在 ~/.codex/sessions,可 resumeThread 恢复)。
    try { session?.child?.stdin?.end(); } catch { /* ignore */ }
    try { session?.child?.kill('SIGTERM'); } catch { /* ignore */ }
  },
};
// ---------- app-server JSON-RPC 客户端(本驱动私有) ----------

function rpc(session, method, params) {
  const id = session._nextId++;
  return new Promise((resolve, reject) => {
    session._pending.set(id, { resolve, reject });
    session.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

function notify(session, method, params) {
  session.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}

// 等一个 turn 的最终回复:await rpc(turn/start 或 turn/steer)返回后,reply 由
// item/completed(agentMessage) 累积,turn/completed 通知到达时 resolve。
// turn/start 的响应本身就带 turn id;steer 返回 {turnId} 即当前活跃 turn。
function waitTurnReply(session, turnId) {
  return new Promise((resolve, reject) => {
    const done = (fn, v) => {
      const ws = session._turnWaiters.get(turnId);
      if (ws) { ws.delete(entry); if (!ws.size) session._turnWaiters.delete(turnId); }
      if (fn === resolve) {
        const text = session._turnReplies.get(turnId) || '';
        session._turnReplies.delete(turnId);
        resolve(text);
      } else fn(v);
    };
    const entry = {
      resolve: () => done(resolve),
      reject: (e) => done(reject, e),
    };
    if (!session._turnWaiters.has(turnId)) session._turnWaiters.set(turnId, new Set());
    session._turnWaiters.get(turnId).add(entry);
  });
}

function settleTurn(session, turnId) {
  const ws = session._turnWaiters.get(turnId);
  if (!ws) return;
  for (const w of [...ws]) w.resolve();
}

function onAppServerData(session, data) {
  session._buf += String(data);
  let i;
  while ((i = session._buf.indexOf('\n')) >= 0) {
    const line = session._buf.slice(0, i).trim();
    session._buf = session._buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    handleAppServerMessage(session, msg);
  }
}

function handleAppServerMessage(session, msg) {
  // 应答:{id, result|error}
  if (msg.id !== undefined && session._pending.has(msg.id)) {
    const p = session._pending.get(msg.id);
    session._pending.delete(msg.id);
    p.resolve(msg);
    return;
  }
  const method = msg.method || '';
  const params = msg.params || {};
  if (method === 'turn/started') {
    const turnId = params.turn?.id;
    if (turnId) session.activeTurnId = turnId;
    return;
  }
  if (method === 'item/completed') {
    // item/completed: {threadId, turnId??, item:{type:'agent_message', text}}
    const item = params.item || {};
    const turnId = params.turnId || item.turnId || session.activeTurnId;
    if (item.type === 'agentMessage' && typeof item.text === 'string' && turnId) {
      const prev = session._turnReplies.get(turnId) || '';
      session._turnReplies.set(turnId, prev ? `${prev}\n${item.text}` : item.text);
    }
    return;
  }
  if (method === 'turn/completed') {
    const turnId = params.turn?.id || params.turnId;
    if (turnId && session.activeTurnId === turnId) session.activeTurnId = null;
    if (turnId) {
      session._finishedTurns.add(turnId);
      settleTurn(session, turnId);
    }
    return;
  }
  // 其余通知(thread/started、item/started、warning 等)不关心。
}
