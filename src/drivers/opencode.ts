// @ts-nocheck
// OpenCode 驱动 —— 用 OpenCode 官方进程内 SDK(@opencode/sdk)驱动 OpenCode。
//
// 进程内模型(跟 Pi 同款):OpenCode.create() 在进程内组装 server,API 调用走内存 HTTP router,
// 不开端口、无网络跳。见 docs/DECISION-official-sdk-integration.md。
// API:
//   const opencode = await OpenCode.create()
//   const session = await opencode.sessions.create({ location: { directory } })
//   const res = await opencode.sessions.prompt({ sessionID: session.id, text })
//   await opencode.close()
//
// session = { opencode, sessionID } —— 同一个 opencode host + sessionID 跨 drive 复用上下文。
// events.subscribe() 是 AsyncIterable,可用于流式;这里 drive 取 prompt 返回体的 assistant 文本。

/** 从 OpenCode 的 SessionMessageAssistant 里抠文本(content 里 type==='text' 的部分)。 */
import { normalizeModel } from './index.ts';
import { join } from 'node:path';
import { opencodeSandbox, readJson } from './isolation.ts';
export function extractText(message) {
  if (!message) return '';
  const content = Array.isArray(message.content) ? message.content : [];
  return content
    .filter((p) => p && p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n')
    .trim();
}

/** 从 message.list 的响应里取最后一条 assistant 文本。 */
export function extractLastAssistantText(listResponse) {
  const messages = Array.isArray(listResponse?.data) ? listResponse.data : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.type === 'assistant') {
      const t = extractText(messages[i]);
      if (t) return t;
    }
  }
  return '';
}

/**
 * 渲染 OpenCode 的 provider 段(纯函数, 可测)。
 * 官方 schema: provider.<id> = { npm, options: { baseURL, apiKey, headers }, models: { "<model>": { name } } }
 */
export function renderOpenCodeProvider({ provider, baseUrl, apiKey, api, headers, model } = {}) {
  const npm = api === 'anthropic-messages' ? '@ai-sdk/anthropic' : '@ai-sdk/openai-compatible';
  return {
    provider: {
      [provider]: {
        npm,
        options: {
          ...(baseUrl ? { baseURL: baseUrl } : {}),
          ...(apiKey ? { apiKey } : {}),
          ...(headers && Object.keys(headers).length ? { headers } : {}),
        },
        ...(model ? { models: { [model]: { name: model } } } : {}),
      },
    },
    ...(model ? { model: `${provider}/${model}` } : {}),
  };
}

/** @type {import('./index.ts').Driver} */
export default {
  name: 'opencode',

  // model = 模型 id(如 'fake-model');provider = 该模型所属的 provider id(如 'fake')。
  // opencode sessions.create 要的是 Model.Ref { id, providerID },不是裸字符串。
  async create({ cwd, model, provider, baseUrl, apiKey, api, headers, sandbox, permissions, sandboxOpts } = {}) {
    const { OpenCode } = await import('@opencode/sdk');
    // 配置完全隔离(用户设计 2026-12-17): config 目录/内容/database 全用我们的,
    // 不读用户 ~/.config/opencode。模型/权限等由 WEBDECK_OPENCODE_CONFIG(JSON)提供。
    let createOpts;
    if (sandbox) {
      const dir = opencodeSandbox(sandbox, sandboxOpts);
      const content = { ...(readJson(join(dir, 'config.json'), {}) || {}), ...(permissions?.config || {}) };
      // provider(我们管): 写进我们自己的 config content(OpenCode 官方 schema:
      //   provider: { "<id>": { npm, options: { baseURL, apiKey, headers }, models: { "<model>": { name } } } }
      //   model: "<providerId>/<model>"
      if (provider && (baseUrl || apiKey)) {
        const npm = api === 'anthropic-messages' ? '@ai-sdk/anthropic' : '@ai-sdk/openai-compatible';
        content.provider = content.provider || {};
        content.provider[provider] = {
          npm,
          options: {
            ...(baseUrl ? { baseURL: baseUrl } : {}),
            ...(apiKey ? { apiKey } : {}),
            ...(headers && Object.keys(headers).length ? { headers } : {}),
          },
          ...(model ? { models: { [model]: { name: model } } } : {}),
        };
        if (model) content.model = `${provider}/${model}`;
      }
      createOpts = {
        config: { directory: dir, file: 'opencode.json', content, project: false, claude: false },
        database: { path: join(dir, 'opencode.db') },
      };
    }
    const opencode = await OpenCode.create(createOpts);
    const modelRef = model && provider ? { id: model, providerID: provider } : undefined;
    const session = await opencode.sessions.create({
      location: { directory: cwd || process.cwd() },
      ...(modelRef ? { model: modelRef } : {}),
    });
    return {
      opencode,
      sessionID: session.id,
      __modelSource: model ? 'pin' : 'default',
      __requestedModel: model ? { id: model, providerID: provider ?? '' } : null,
    };
  },

  // 取内部会话 id(opencode sessionID, create 时即有)。
  captureSessionId(handle) { return handle?.sessionID || null; },

  async drive(handle, text) {
    const { opencode, sessionID } = handle;
    // prompt 是异步入队(steer/queue 语义),返回的是 user inbox 消息,不是 assistant 回复。
    // 先等会话空闲,再读 message.list 拿最后一条 assistant 的文本。
    await opencode.sessions.prompt({ sessionID, text });
    await opencode.experimental.session.wait({ sessionID });
    const out = await opencode.message.list({ sessionID, order: 'asc', limit: 50 });
    return extractLastAssistantText(out);
  },

  async history(handle, n = 20) {
    // messages.list({sessionID, limit}) —— 纯读,零留痕
    const { opencode, sessionID } = handle;
    try {
      const res = await opencode.message.list({ sessionID, limit: n, order: 'desc' });
      const msgs = Array.isArray(res?.data) ? res.data : [];
      return msgs.slice(-n).reverse();
    } catch {
      return [];
    }
  },

  async describeModel(handle) {
    // OpenCode 的会话自带 model（session.info.model = {id, providerID, variant}），
    // 且官方语义：**会话已选模型优先于配置默认** —— 不传 model 时就是沿用它。
    const { opencode, sessionID } = handle;
    try {
      const info = await opencode.sessions.get({ sessionID });
      const m = info?.model;
      if (m?.id) {
        return normalizeModel({
          provider: m.providerID ?? '',
          id: m.id,
          source: handle?.__modelSource === 'pin' ? 'pin' : 'inherited',
        });
      }
    } catch { /* 退路：用请求的 model */ }
    const req = handle?.__requestedModel;
    if (req) return normalizeModel({ id: req, source: 'pin' });
    return null;
  },

  async dispose(handle) {
    if (handle?.opencode && typeof handle.opencode.close === 'function') {
      await handle.opencode.close();
    }
  },
};