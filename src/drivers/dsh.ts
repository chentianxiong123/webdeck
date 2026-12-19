// @ts-nocheck
// dsh 驱动 —— 用 dsh 官方 npm SDK(@deepseek-ai/dsh-sdk-client)驱动 DeepSeek Harness。
//
// API: new DeepSeekHarness({ launch:{command,args}, provider, model, maxTokens }) → harness.run(text) → result.finalResponse。
// 底层:spawn dsh runtime 子进程 + stdio JSON-RPC(sdk-minimal profile 含 JSON-RPC server 行),子进程懒启动、跨 run() 复用。
// 见 docs/DECISION-official-sdk-integration.md —— 官方 SDK 是唯一稳定集成路径。
//
// 启动命令:dsh SDK 不做 bundled-runtime 解析,必须显式给 launch。默认用全局 dsh 的 bin.js + sdk-minimal profile
// (跟 Python 官方 SDK 的 `dsh --profile sdk-minimal` 同款),可用 DSH_LAUNCH_COMMAND / DSH_LAUNCH_ARGS 覆盖。
import { extractLastAssistantText, normalizeModel } from './index.ts';

// dsh bin 解析顺序:DSH_BIN_JS env > 本地 node_modules(devDependency,CI 用)> 全局路径。
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { dshSandbox } from './isolation.ts';
const DSH_BIN_JS =
  process.env.DSH_BIN_JS ||
  (() => {
    try {
      return createRequire(import.meta.url).resolve('@deepseek-ai/dsh/lib/bin.js');
    } catch {
      return '/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js';
    }
  })();
const DSH_PROFILE = process.env.DSH_PROFILE || 'sdk-minimal';

/** 组装 launch spec(command + args)。默认 `node <bin.js> --profile <profile>`。 */
function buildLaunch(profileOverride?: string) {
  if (process.env.DSH_LAUNCH_COMMAND) {
    return {
      command: process.env.DSH_LAUNCH_COMMAND,
      args: process.env.DSH_LAUNCH_ARGS ? process.env.DSH_LAUNCH_ARGS.split(' ') : [],
    };
  }
  return {
    command: 'node',
    args: [DSH_BIN_JS, '--profile', profileOverride || DSH_PROFILE],
  };
}

/**
 * @type {import('./index.ts').Driver}
 * session = DeepSeekHarness 实例(子进程懒启动,跨 drive 复用上下文)。
 */
export default {
  name: 'dsh',

  async create({ cwd, model, provider, profile, dshHome, baseUrl, apiKey, api, headers, env, sandbox, sandboxOpts } = {}) {
    const { DeepSeekHarness } = await import('@deepseek-ai/dsh-sdk-client');
    // 模型:显式 pin(model) > 环境变量 DSH_MODEL > SDK 内置默认(deepseek-official / deepseek-v4-flash)
    const effectiveModel = model || process.env.DSH_MODEL || null;
    // profile:显式配置 > WEBDECK_DSH_PROFILE/DSH_PROFILE > sdk-minimal
    const effectiveProfile = profile || process.env.WEBDECK_DSH_PROFILE || process.env.DSH_PROFILE || DSH_PROFILE;
    // 配置完全隔离(用户设计 2026-12-17): 假 HOME + XDG_CONFIG_HOME, 不读用户 ~/.dsh。
    let launch: any = buildLaunch(effectiveProfile);
    // provider(我们管): 自定义端点走 env 约定(DSH_BASE_URL / DSH_API_KEY / DSH_MODEL)
    const providerEnv: Record<string, string> = {};
    if (baseUrl) providerEnv.DSH_BASE_URL = baseUrl;
    if (apiKey) providerEnv.DSH_API_KEY = apiKey;
    if (model) providerEnv.DSH_MODEL = model;
    if (dshHome) providerEnv.DSH_HOME = dshHome;
    if (sandbox) {
      const { home } = dshSandbox(sandbox, sandboxOpts);
      launch = { ...launch, env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), ...providerEnv, ...(env || {}) } };
    } else if (Object.keys(providerEnv).length) {
      launch = { ...launch, env: { ...process.env, ...providerEnv, ...(env || {}) } };
    }
    const harness = new DeepSeekHarness({
      launch,
      ...(cwd ? { cwd } : {}),
      ...(effectiveModel ? { model: effectiveModel } : {}),
    });
    harness.__modelSource = model ? 'pin' : (process.env.DSH_MODEL ? 'pin' : 'default');
    harness.__requestedModel = effectiveModel;
    return harness;
  },

  async drive(harness, text) {
    // run() 返回 RunResult { sessionId, finalResponse, events, notifications }
    const result = await harness.run(text);
    const resp = String(result?.finalResponse ?? '');
    // 缓存本次 run 的事件,供 history() 读(纯读已发生的事件,不重新提问)
    if (result?.events) harness.__lastEvents = result.events;
    // 内部会话 id: run() 才返回 sessionId, 缓存供 captureSessionId 读(首轮前为 null)。
    if (result?.sessionId) harness.__sessionId = result.sessionId;
    if (resp) return resp;
    // 兜底:从事件流抠最后一条 assistant 文本
    return extractLastAssistantText(result?.events ?? []);
  },

  // 取内部会话 id(dsh run() 返回的 sessionId, 缓存到 harness 上)。
  captureSessionId(harness) { return harness?.__sessionId || null; },

  async history(harness, n = 20) {
    // dsh SDK 的高层 API 不直接暴露历史列表;这里给最近一次 run 的事件流。
    // 完整历史可用低层 HarnessClient.subscribe / session 协议拿(后续可扩展)。
    const events = Array.isArray(harness?.__lastEvents) ? harness.__lastEvents : [];
    return n > 0 ? events.slice(-n) : events.slice();
  },

  async describeModel(harness) {
    // dsh 没有"会话继承"语义:模型是 harness 级参数,给什么用什么。
    // 实际在用的:从最近一次 run 的事件里读(若有 model 事件);否则返回我们请求的那个。
    const events = Array.isArray(harness?.__lastEvents) ? harness.__lastEvents : [];
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e && typeof e === 'object' && (e.model || e.modelId || e.payload?.model)) {
        const id = e.model || e.modelId || e.payload?.model;
        if (id) return normalizeModel({ provider: e.provider ?? 'deepseek-official', id, source: harness?.__modelSource ?? 'default' });
      }
    }
    const req = harness?.__requestedModel;
    if (req) return normalizeModel({ provider: process.env.DSH_PROVIDER ?? 'deepseek-official', id: req, source: harness?.__modelSource ?? 'default' });
    return null;
  },

  async dispose(harness) {
    // close() 必须调,否则子进程不被回收(走 stdin-EOF→SIGTERM→SIGKILL 阶梯)
    if (harness && typeof harness.close === 'function') {
      await harness.close();
    }
  },
};