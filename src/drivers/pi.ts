// @ts-nocheck
// Pi 驱动 —— 用 Pi SDK(@earendil-works/pi-coding-agent)进程内驱动 Pi。
// API 见 docs/EXPERIENCE-sdk-drive.md:createAgentSession → session.prompt → 取最后 assistant 文本 → dispose。
//
// 会话复用铁律（2026-12-15 纠正）:createAgentSession 的 continueSession 选项新版 SDK 已不读，
// 不传 sessionManager 时每次都会新建空会话。**禁止出新会话**:必须显式 SessionManager.open()
// 打开已有 jsonl（找不到就抛错）。只有显式 WEBDECK_PI_NEW_SESSION=1 才允许新建一个。
//
// 模型策略(docs/DECISION-model-signal.md):**沿用优先**。
// Pi 的会话文件 ~/.pi/agent/sessions/**/<id>.jsonl 里记录了 model_change 事件(provider + modelId)，
// 恢复旧会话时读它，把原模型带回去；只有显式 pin(model 参数)才覆盖。
import { extractLastAssistantText, normalizeModel } from './index.ts';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { piSandbox, envList } from './isolation.ts';
import { writeJsonAtomic } from './atomic.ts';

// Pi 会话根目录:默认 ~/.pi/agent/sessions;设 WEBDECK_PI_HOME 隔离到临时目录(测试用)。
function piSessionsRoot() {
  return process.env.WEBDECK_PI_HOME
    ? join(process.env.WEBDECK_PI_HOME, 'agent', 'sessions')
    : join(homedir(), '.pi', 'agent', 'sessions');
}

// Pi SDK 加载:PI_SDK_PATH env 优先;否则走 ESM 包名解析(devDependency 装在本地 node_modules 时直接吃到;
// 本地开发没装 devDeps 时回退到全局 @agegr/pi-web 内嵌的那份)。
const PI_SDK_LOCAL = '@earendil-works/pi-coding-agent';
const PI_SDK_GLOBAL =
  '/usr/local/lib/node_modules/@agegr/pi-web/node_modules/@earendil-works/pi-coding-agent/dist/index.js';
async function importPiSdk() {
  if (process.env.PI_SDK_PATH) return import(process.env.PI_SDK_PATH);
  try {
    return await import(PI_SDK_LOCAL);
  } catch {
    return import(PI_SDK_GLOBAL);
  }
}

/**
 * 读 Pi 会话文件里最后一次 model_change 事件 → {provider, modelId}。
 * 这是"原会话自带的模型"的权威来源。
 * @param {string|undefined} sessionFile
 */
async function readSessionModel(sessionFile) {
  if (!sessionFile) return null;
  let raw;
  try { raw = await readFile(sessionFile, 'utf8'); } catch { return null; }
  let found = null;
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let d;
    try { d = JSON.parse(s); } catch { continue; }
    if (d.type === 'model_change' && d.modelId) {
      found = { provider: d.provider ?? '', id: d.modelId };
    }
  }
  return found;
}

/**
 * 找该 cwd 下最近的 Pi 会话文件（用于恢复前的模型探测）。
 * @param {string} cwd
 */
async function findRecentSessionFile(cwd) {
  const root = piSessionsRoot();
  const dir = join(root, `--${cwd.replace(/^\//, '').replace(/[/]/g, '-')}--`);
  let names = [];
  try { names = await readdir(dir); } catch { /* 目录不存在 */ }
  const files = names.filter((n) => n.endsWith('.jsonl')).sort();
  if (!files.length) return undefined;
  return join(dir, files[files.length - 1]);
}

/**
 * 渲染 Pi 的 models.json provider 条目(纯函数, 可测)。
 * 官方 schema: { providers: { "<id>": { baseUrl, apiKey, api, headers, models: [{ id, name }] } } }
 */
export function renderPiProvider({ provider, baseUrl, apiKey, api, headers, model } = {}) {
  return {
    ...(baseUrl ? { baseUrl } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(api ? { api } : {}),
    ...(headers && Object.keys(headers).length ? { headers } : {}),
    ...(model ? { models: [{ id: model, name: model }] } : {}),
  };
}

/** @type {import('./index.ts').Driver} */
export default {
  name: 'pi',

  async create({ cwd, model, provider, baseUrl, apiKey, api, headers, sandbox, permissions, sandboxOpts, sessionFile } = {}) {
    const SDK = await importPiSdk();
    const { createAgentSession, ModelRuntime, resolveCliModel } = SDK;
    const workDir = cwd || process.cwd();

    // 选模型（沿用优先）：
    //   1. 显式 pin(model 参数) —— 最高优先级；不读宿主 shell 的 PI_MODEL/PI_PROVIDER
    //      (宿主被 Pi 会话启动时会带 PI_MODEL=宿主模型, 泄漏进来会覆盖每个 agent 的模型)
    //   2. 原会话继承(读 sessionFile 的 model_change) —— 长效对话要稳定
    //   3. 全局默认(settings) —— 兜底
    const pinned = model;
    let effectiveModel = null;
    let source = 'default';
    if (pinned) {
      effectiveModel = { id: pinned, provider: provider ?? '' };
      source = 'pin';
    } else {
      // 会话文件显式指定时, 读该文件的 model_change; 否则回退 cwd 最近文件
      const inheritFrom = sessionFile || process.env.WEBDECK_PI_SESSION_FILE || (await findRecentSessionFile(workDir));
      const inherited = await readSessionModel(inheritFrom);
      if (inherited) {
        effectiveModel = inherited;
        source = 'inherited';
      }
    }

    // 配置完全隔离(用户设计 2026-12-17): agentDir(配置/扩展/settings)用我们的;
    // 凭据 auth.json 与模型目录 models.json 复制进隔离目录(见 isolation.js)。
    const agentDir = sandbox ? piSandbox(sandbox, sandboxOpts) : null;
    // provider(我们管): 写我们自己的 models.json(Pi 官方 schema:
    //   { providers: { "<id>": { baseUrl, apiKey, api, headers, models: [{ id, name }] } } })
    // 写在隔离目录内, 不碰用户 ~/.pi/agent/models.json。
    if (agentDir && provider && (baseUrl || apiKey)) {
      const modelsFile = join(agentDir, 'models.json');
      let existing = {};
      try { existing = JSON.parse(await readFile(modelsFile, 'utf8')); } catch { /* 无则新建 */ }
      const providerId = provider;
      existing.providers = existing.providers || {};
      existing.providers[providerId] = {
        ...(baseUrl ? { baseUrl } : {}),
        ...(apiKey ? { apiKey } : {}),
        ...(api ? { api } : {}),
        ...(headers && Object.keys(headers).length ? { headers } : {}),
        ...(model ? { models: [{ id: model, name: model }] } : {}),
      };
      await writeJsonAtomic(modelsFile, existing, { private: true });
    }
    const modelRuntime = await ModelRuntime.create({
      allowModelNetwork: true,
      ...(agentDir ? { authPath: join(agentDir, 'auth.json'), modelsPath: join(agentDir, 'models.json') } : {}),
    });
    const picked = resolveCliModel({
      cliProvider: effectiveModel?.provider || provider,
      cliModel: effectiveModel?.id,
      modelRuntime,
    });
    const m = picked.model; // undefined = 用 settings 默认

    // webdeck 子代理默认无记忆：用内存 session（不落盘、不抢别人的会话文件）。
    // 显式传 sessionFile（或 WEBDECK_PI_SESSION_FILE）时才复用已有会话并校验漂移。
    const { SessionManager } = SDK;
    if (!SessionManager?.open || !SessionManager?.inMemory) {
      throw new Error('[pi] SDK 缺 SessionManager.open/inMemory，拒绝启动（升级 SDK 或检查 PI_SDK_PATH）');
    }
    const explicitFile = sessionFile || process.env.WEBDECK_PI_SESSION_FILE || '';
    const targetFile = explicitFile || null;
    let sessionManager;
    if (targetFile) {
      sessionManager = SessionManager.open(targetFile);
    } else {
      sessionManager = SessionManager.inMemory();
    }
    const expectId = sessionManager.getSessionId();
    // 工具权限自己配(官方 SDK): tools 白名单 / excludeTools 黑名单 / noTools 全关
    //   WEBDECK_PI_TOOLS='read,bash'  WEBDECK_PI_EXCLUDE_TOOLS='bash'  WEBDECK_PI_NO_TOOLS='all|builtin'
    const perm = permissions || {};
    const tools = perm.tools?.length ? perm.tools : envList(process.env.WEBDECK_PI_TOOLS);
    const excludeTools = perm.excludeTools?.length ? perm.excludeTools : envList(process.env.WEBDECK_PI_EXCLUDE_TOOLS);
    const noTools = perm.noTools || process.env.WEBDECK_PI_NO_TOOLS || '';
    const wrapper = await createAgentSession({
      model: m, cwd: workDir, sessionManager,
      ...(agentDir ? { agentDir } : {}),
      ...(tools ? { tools } : {}),
      ...(excludeTools ? { excludeTools } : {}),
      ...(noTools === 'all' || noTools === 'builtin' ? { noTools } : {}),
    });
    const session = wrapper.session ?? wrapper;
    // 铁律断言：续会话后的 id 必须和打开的一致，否则就是又新开了，立即停机
    const gotId = session?.sessionId || sessionManager.getSessionId();
    const gotFile = session?.sessionFile || sessionManager.getSessionFile();
    if (expectId && gotId && gotId !== expectId) {
      throw new Error(`[pi] 会话 id 漂移：打开 ${expectId} 却得到 ${gotId}，疑似新建，拒绝启动`);
    }
    if (targetFile && gotFile && gotFile !== targetFile) {
      throw new Error(`[pi] 会话文件漂移：打开 ${targetFile} 却得到 ${gotFile}，疑似新建，拒绝启动`);
    }
    session.__modelSource = source;
    session.__requestedModel = effectiveModel;
    return session;
  },

  // 取内部会话 id（= PI_SESSION_ID，SDK 的 sessionManager.getSessionId()）。
  // 这是 agent 用 x-webdeck-session 头证明自己身份的那个值；无则回退文件名里的 id。
  captureSessionId(session) {
    const direct = session?.sessionId || session?.sessionManager?.getSessionId?.() || session?.id;
    if (direct) return String(direct);
    const f = session?.sessionFile;
    if (f) return String(f).split('/').pop().replace(/\.jsonl$/, '') || null;
    return null;
  },

  async drive(session, text) {
    // 忙时排队(agent 天生功能, 非邮箱功劳): session 正在 streaming 时直接
    // session.prompt(text) 会抛错(Agent is already processing...), 必须带
    // streamingBehavior:'followUp' 入队——当前轮全部工具调用跑完、agent 停稳
    // 后按序投递为下一轮, 不打断推理。闲时 prompt 照常起新轮。
    const opts = session?.isStreaming ? { streamingBehavior: 'followUp' } : undefined;
    await session.prompt(text, opts);
    return extractLastAssistantText(session.messages);
  },

  async history(session, n = 20) {
    // Pi 消息全在内存 session.messages 里,纯读,零留痕
    const msgs = Array.isArray(session?.messages) ? session.messages : [];
    return n > 0 ? msgs.slice(-n) : msgs.slice();
  },

  async describeModel(session) {
    // 实际在用的模型：session.model / routedModel（SDK 直接暴露），source 记我们怎么选的
    const live = session?.routedModel?.model ?? session?.model;
    const liveNorm = live
      ? normalizeModel({ provider: live.provider, id: live.id, source: session?.__modelSource ?? 'default' })
      : null;
    if (liveNorm) return liveNorm;
    // 退路：会话文件里的 model_change
    const inherited = await readSessionModel(session?.sessionFile);
    return inherited ? normalizeModel({ ...inherited, source: session?.__modelSource ?? 'inherited' }) : null;
  },

  async dispose(session) {
    if (session && typeof session.dispose === 'function') {
      await session.dispose();
    }
  },
};