// @ts-nocheck
// Claude 驱动 —— 用 Claude Agent SDK(@anthropic-ai/claude-agent-sdk)的 query() 进程内驱动 Claude。
//
// ⚠️ 包名纠正：带 query() 的 SDK 是 @anthropic-ai/claude-agent-sdk，**不是** @anthropic-ai/claude-code。
//   @anthropic-ai/claude-code 是 CLI 二进制包(bin/claude.exe, spawn 用)，无 query 导出。
// 常驻流模式(2026-12-16):create() 起一个 query()(prompt=自维护的异步输入流),
// streamInput 把用户消息持续喂进去;drive() 只是 push 一条并等对应 result 回来。
// 忙时第二条直接进 CLI 命令队列排成下一 turn——这是 Claude 会话自己的队列,
// 不 spawn 新进程、不靠 relay 排队(与 Pi followUp / Codex turn/steer 同构)。
// result 消息是「本 turn 的最终文本」(SDK 文档:exactly one result per turn),
// 多条在飞时按发送顺序 FIFO 结算。streamInput 的 priority 默认语义=排队成下一 turn。
import { extractLastAssistantText, normalizeModel } from './index.ts';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readFileSync } from 'node:fs';
import { claudeSandbox, envList } from './isolation.ts';

// Claude transcript 根目录:默认 ~/.claude/projects;设 WEBDECK_CLAUDE_HOME 隔离(测试用)。
function claudeProjectsRoot() {
  return process.env.WEBDECK_CLAUDE_HOME
    ? join(process.env.WEBDECK_CLAUDE_HOME, 'projects')
    : join(homedir(), '.claude', 'projects');
}

/** 读 Claude 的磁盘 transcript(JSONL)最后 n 条 user/assistant 消息。纯读,零留痕。 */
async function readTranscript(sessionId, n) {
  if (!sessionId) return [];
  const root = claudeProjectsRoot();
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const p = join(root, dir.name, `${sessionId}.jsonl`);
    let raw;
    try { raw = await readFile(p, 'utf8'); } catch { continue; }
    const msgs = [];
    for (const line of raw.split('\n')) {
      const s = line.trim();
      if (!s) continue;
      let d;
      try { d = JSON.parse(s); } catch { continue; }
      const t = d.type;
      if (t !== 'user' && t !== 'assistant') continue;
      const m = d.message || {};
      msgs.push({ role: m.role || t, content: m.content, uuid: d.uuid, timestamp: d.timestamp });
    }
    return n > 0 ? msgs.slice(-n) : msgs;
  }
  return [];
}

/**
 * 读 Claude 会话里实际在用的模型（assistant 消息的 message.model 字段）。
 * 这是"原会话自带的模型"的权威来源。
 * @param {string|undefined} sessionId
 */
async function readSessionModel(sessionId) {
  if (!sessionId) return null;
  const root = claudeProjectsRoot();
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const p = join(root, dir.name, `${sessionId}.jsonl`);
    let raw;
    try { raw = await readFile(p, 'utf8'); } catch { continue; }
    let found = null;
    for (const line of raw.split('\n')) {
      const s = line.trim();
      if (!s) continue;
      let d;
      try { d = JSON.parse(s); } catch { continue; }
      const m = d.message || {};
      if (m.model) found = { provider: 'anthropic', id: m.model };
    }
    if (found) return found;
  }
  return null;
}

/**
 * @type {import('./index.ts').Driver}
 * session = { cwd, model, sessionId } —— sessionId 首轮从 init 消息拿，后续 resume 它。
 *
 * 沙箱化(测试用):
 *   cfg.settingSources —— 透传给 SDK(如 []:完全不加载用户/项目 settings,
 *                        避免 ~/.claude/settings.json 的 env 块覆盖 ANTHROPIC_BASE_URL)
 *   cfg.claudeConfigDir —— 设置 CLAUDE_CONFIG_DIR(CLI 的配置目录,默认读 ~/.claude)
 *   cfg.env             —— 额外 env 透传给 CLI 子进程(合并在 process.env 之上)
 */
/**
 * 渲染 Claude 的 provider env(纯函数, 可测)。 */
export function renderClaudeProviderEnv({ baseUrl, apiKey, headers } = {}) {
  const env = {};
  if (baseUrl) env.ANTHROPIC_BASE_URL = baseUrl;
  if (apiKey) env.ANTHROPIC_AUTH_TOKEN = apiKey;
  if (headers && Object.keys(headers).length) {
    env.ANTHROPIC_CUSTOM_HEADERS = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join(',');
  }
  return env;
}

/** 读用户 ~/.claude/settings.json 的 env 里 ANTHROPIC_*(真实 token 常在这)。 */
export function inheritClaudeEnvFromSettings() {
  try {
    const settings = JSON.parse(readFileSync(join(homedir(), '.claude', 'settings.json'), 'utf8'));
    const env = settings?.env || {};
    const out = {};
    for (const [k, v] of Object.entries(env)) {
      if (/^ANTHROPIC_(AUTH_TOKEN|API_KEY|BASE_URL|MODEL|DEFAULT_)/.test(k) && v) out[k] = v;
    }
    return out;
  } catch { return {}; }
}

export default {
  name: 'claude',

  // create 只建会话描述符,不起 query:query 是常驻流,首轮 drive 时才拉起
  // (与旧行为一致:从没 drive 过的 session 不持有任何子进程)。
  async create({ cwd, model, baseUrl, apiKey, api, headers, settingSources, claudeConfigDir, env, sandbox, permissions, sandboxOpts } = {}) {
    // 配置完全隔离(用户设计 2026-12-17): 我们的 CLAUDE_CONFIG_DIR + settingSources 默认 []
    // (官方 SDK 的「SDK isolation mode」), 不读用户真 settings/扩展。
    // 凭据 .credentials.json 与 projects(会话存储)继承(见 isolation.js)。
    const cfgDir = claudeConfigDir || (sandbox ? claudeSandbox(sandbox, sandboxOpts) : null);
    // 权限自己配(官方 SDK): 配置文件 permissions.claude 优先, env 兜底(都由 config 层合并好传入)。
    const perm = permissions || {};
    const sources = settingSources !== undefined
      ? settingSources
      : (perm.settingSources ?? envList(process.env.WEBDECK_CLAUDE_SETTING_SOURCES) ?? []);
    const permissionMode = perm.permissionMode
      || process.env.WEBDECK_CLAUDE_PERMISSION_MODE || 'bypassPermissions';
    const allowedTools = perm.allowedTools?.length ? perm.allowedTools : envList(process.env.WEBDECK_CLAUDE_ALLOWED_TOOLS);
    const disallowedTools = perm.disallowedTools?.length ? perm.disallowedTools : envList(process.env.WEBDECK_CLAUDE_DENIED_TOOLS);
    // provider(我们管): 自定义端点走官方 Claude Code 的 env 约定
    //   ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN(第三方网关) 或 ANTHROPIC_API_KEY(官方)
    //   ANTHROPIC_CUSTOM_HEADERS: 额外请求头(逗号分隔 k:v)
    // 凭据继承兜底: 用户真实 token 常在 ~/.claude/settings.json 的 env(不在 .credentials.json),
    //   隔离(settingSources=[])后必须显式注入, 否则实战丢认证。
    const providerEnv = renderClaudeProviderEnv({ baseUrl, apiKey, headers });
    if (!baseUrl && !apiKey && !env?.ANTHROPIC_AUTH_TOKEN && !env?.ANTHROPIC_API_KEY) {
      const inherited = inheritClaudeEnvFromSettings();
      Object.assign(providerEnv, inherited);
    }
    return {
      cwd: cwd || process.cwd(),
      model: model || undefined,
      sessionId: null,
      settingSources: sources,
      claudeConfigDir: cfgDir,
      permissionMode,
      allowedTools,
      disallowedTools,
      extraEnv: { ...providerEnv, ...(env || {}) },
      providerEnv,
      __modelSource: model ? 'pin' : 'default',
      _q: null,            // Query 对象(常驻)
      _push: null,         // 输入流 push 函数
      _streamDone: null,   // streamInput 的 Promise(结束时 resolve)
      _waiters: [],        // FIFO:每条 drive 的 {resolve, reject}
      _curText: '',        // 当前 turn 累积的 assistant 文本(兜底)
      _dead: null,         // 流结束错误(供后续 drive 立即 reject)
    };
  },

  // 确保常驻 query 流在跑;已死则抛。流的消费循环在后台跑:
  // init -> 抓 sessionId;result -> 按 FIFO 结算最早的 waiter;
  // 流结束/抛错 -> 把全部 waiter reject 并标记 _dead(下次 drive 走冷启动重连)。
  async _ensureStream(session) {
    // 并发首调防重:_ensureStream 里的 await import 会让两条 drive 都以为没流而各起一个。
    if (session._starting) return session._starting;
    if (session._q && !session._dead) return session._q;
    session._starting = this._startStream(session);
    try { return await session._starting; } finally { session._starting = null; }
  },

  async _startStream(session) {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const options = {
      cwd: session.cwd,
      ...(session.model ? { model: session.model } : {}),
      ...(session.sessionId ? { resume: session.sessionId } : {}),
      ...(session.settingSources !== undefined ? { settingSources: session.settingSources } : {}),
      // 权限自己配(官方 SDK): permissionMode / allowedTools / disallowedTools
      ...(session.permissionMode ? { permissionMode: session.permissionMode } : {}),
      ...(session.allowedTools ? { allowedTools: session.allowedTools } : {}),
      ...(session.disallowedTools ? { disallowedTools: session.disallowedTools } : {}),
      ...(session.extraEnv || session.claudeConfigDir
        ? { env: {
            ...process.env,
            ...(session.claudeConfigDir ? { CLAUDE_CONFIG_DIR: session.claudeConfigDir } : {}),
            ...(session.extraEnv ?? {}),
          } }
        : {}),
    };
    // 自维护输入流:drive() push 消息进来,streamInput 喂给 CLI;不关流=常驻多轮。
    let pushMsg;
    const inputQueue = [];
    let inputResolve = null;
    const inputStream = {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            if (inputQueue.length) return { value: inputQueue.shift(), done: false };
            return new Promise((resolve) => { inputResolve = resolve; });
          },
          async return() { return { done: true }; },
        };
      },
    };
    session._push = (msg) => {
      if (inputResolve) { const r = inputResolve; inputResolve = null; r({ value: msg, done: false }); }
      else inputQueue.push(msg);
    };
    const q = query({ prompt: inputStream, options });
    session._q = q;
    session._dead = null;
    session._streamDone = (async () => {
      try {
        for await (const msg of q) {
          consumeClaudeMessage(session, msg);
        }
      } catch (e) {
        session._dead = e;
        const ws = session._waiters.splice(0);
        for (const w of ws) w.reject(e);
      }
    })();
    // prompt 已传入 inputStream:query() 内部直接消费它喂 CLI(无需再调 streamInput)。
    return q;
  },

  // drive:把一条消息推进常驻输入流,等它那一 turn 的 result。
  // 忙时(上一轮还没 result)第二条 drive 直接入 CLI 命令队列——不阻塞在
  // 调用方串行上,两条的 drive Promise 按发送序 FIFO 结算。这就是「忙时直接发」。
  async drive(session, text) {
    await this._ensureStream(session);
    if (session._dead) throw session._dead;
    const reply = new Promise((resolve, reject) => {
      session._waiters.push({ resolve, reject });
    });
    session._push({
      type: 'user',
      message: { role: 'user', content: String(text ?? '') },
      parent_tool_use_id: null,
    });
    return reply;
  },

  async history(session, n = 20) {
    // 磁盘 JSONL transcript,纯读,零留痕
    return readTranscript(session?.sessionId, n);
  },

  async describeModel(session) {
    // 实际在用的模型：init 消息里的 model；没有则从 transcript 的 assistant 消息读
    const live = session?.__liveModel;
    if (live) return normalizeModel({ ...live, source: session?.__modelSource ?? 'default' });
    const inherited = await readSessionModel(session?.sessionId);
    if (inherited) return normalizeModel({ ...inherited, source: session?.sessionId ? 'inherited' : 'default' });
    if (session?.model) return normalizeModel({ provider: 'anthropic', id: session.model, source: 'pin' });
    return null;
  },

  // 取内部会话 id(claude 框架的 sessionId, 首轮 init 后才有)。
  captureSessionId(session) { return session?.sessionId || null; },

  async dispose(session) {
    // 关常驻 query 子进程(terminate underlying process),sessionId 仍可供将来
    // 用 resume 冷启动续上(describeModel/history 走磁盘 transcript 不受影响)。
    // close() 是同步发起关闭;子进程真正退出要等它写完收尾——await 流消费循环
    // 结束(_streamDone),否则调用方(如测试沙箱)立刻删目录会撞 ENOTEMPTY。
    try { session?._q?.close?.(); } catch { /* ignore */ }
    session._q = null;
    session._push = null;
    try { await Promise.race([session._streamDone, new Promise((r) => setTimeout(r, 3000))]); } catch { /* ignore */ }
  },
};
// 流消息消费:init 抓 sessionId/model;result 按 FIFO 结算一个 waiter;
// assistant 消息仅作兜底累积(result 缺失文本时用)。
function consumeClaudeMessage(session, msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'system' && msg.subtype === 'init' && msg.session_id) {
    session.sessionId = msg.session_id;
  }
  if (msg.model) session.__liveModel = { provider: 'anthropic', id: msg.model };
  if (msg.type === 'assistant') {
    const t = extractLastAssistantText([msg]);
    if (t) session._curText = t;
  }
  if (msg.type === 'result') {
    const w = session._waiters.shift();
    if (!w) return;
    const text = typeof msg.result === 'string' && msg.result ? msg.result : (session._curText || '');
    session._curText = '';
    w.resolve(text);
  }
}
