/** 本地子代理执行器：长命 SDK worker（可池化成 N 个手）+ 单次 OpenAI 客户端。 */

import path from "node:path";
import type { AppConfig } from "./config.ts";
import { getDriver, type AgentDriver } from "./drivers/index.ts";
import { LocalModelClient, type WorkerClient } from "./subagent.ts";
import { SubagentError } from "./errors.ts";

export function buildDriverOptions(cfg: AppConfig): any {
  const a = cfg.agent;
  const sandbox = a.sandbox ? path.resolve(a.sandbox_dir || path.join(cfg.state_dir, "sandbox")) : undefined;
  const env: Record<string, string> = { ...a.env };
  if (a.codex_home) env.CODEX_HOME = a.codex_home;
  return {
    cwd: cfg.workspace,
    model: a.model || undefined,
    provider: a.provider || undefined,
    baseUrl: a.base_url || undefined,
    apiKey: a.api_key || undefined,
    api: a.api || undefined,
    headers: a.headers,
    env,
    sandbox,
    dshHome: a.dsh_home || undefined,
    profile: a.profile || undefined,
    sessionFile: a.session_file || undefined,
    settingSources: a.setting_sources ?? undefined,
    claudeConfigDir: a.claude_config_dir || undefined,
    permissions: {
      permissionMode: a.permission_mode || undefined,
      allowedTools: a.allowed_tools.length ? a.allowed_tools : undefined,
      disallowedTools: a.disallowed_tools.length ? a.disallowed_tools : undefined,
      settingSources: a.setting_sources ?? undefined,
      sandboxMode: a.codex_sandbox || undefined,
      approvalPolicy: a.codex_approval || undefined,
      tools: a.pi_tools.length ? a.pi_tools : undefined,
      excludeTools: a.pi_exclude_tools.length ? a.pi_exclude_tools : undefined,
      noTools: a.pi_no_tools || undefined,
      config: a.opencode_config,
    },
  };
}

/** 一个长命 SDK worker：同一个 session 跨任务保留上下文；出错销毁，下次自动重建。 */
export class DriverClient implements WorkerClient {
  private mode: string;
  private driverOpts: any;
  private driver: AgentDriver | null = null;
  private session: any = null;
  private busy = false;

  constructor(mode: string, driverOpts: any) {
    this.mode = mode;
    this.driverOpts = driverOpts;
  }

  async chat(system: string, user: string, _opts?: { maxTokens?: number | null }): Promise<string> {
    if (this.busy) throw new SubagentError(`worker ${this.mode} 被重复使用`);
    this.busy = true;
    try {
      if (!this.driver) this.driver = await getDriver(this.mode);
      if (!this.session) this.session = await this.driver.create(this.driverOpts);
      const prompt = `${system}\n\n${user}`;
      try {
        const reply = await this.driver.drive(this.session, prompt);
        return String(reply ?? "");
      } catch (e) {
        await this.reset();
        throw e;
      }
    } finally {
      this.busy = false;
    }
  }

  async reset(): Promise<void> {
    const session = this.session;
    this.session = null;
    if (session && this.driver) {
      await Promise.resolve(this.driver.dispose(session)).catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    await this.reset();
  }
}

/** N 个长命 worker：同一 worker 串行、不同 worker 并行；任务来自 web 的分发。 */
export class WorkerPool implements WorkerClient {
  private slots: DriverClient[];
  private idle: DriverClient[];
  private waiters: Array<{ resolve: (slot: DriverClient) => void; reject: (e: unknown) => void }> = [];
  private closed = false;

  constructor(modeOrSlots: string | DriverClient[], driverOpts?: any) {
    if (Array.isArray(modeOrSlots)) {
      this.slots = modeOrSlots;
    } else {
      const count = 1;
      this.slots = Array.from({ length: count }, () => new DriverClient(modeOrSlots, driverOpts));
    }
    this.idle = [...this.slots];
  }

  static forConfig(cfg: AppConfig): WorkerPool {
    const opts = buildDriverOptions(cfg);
    const n = Math.max(1, cfg.agent.workers);
    return new WorkerPool(Array.from({ length: n }, () => new DriverClient(cfg.agent.mode, opts)));
  }

  private acquire(): Promise<DriverClient> {
    if (this.closed) return Promise.reject(new SubagentError("worker 池已关闭"));
    const slot = this.idle.pop();
    if (slot) return Promise.resolve(slot);
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  private release(slot: DriverClient): void {
    if (this.closed) return;
    const next = this.waiters.shift();
    if (next) next.resolve(slot);
    else this.idle.push(slot);
  }

  async chat(system: string, user: string, opts?: { maxTokens?: number | null }): Promise<string> {
    const slot = await this.acquire();
    try {
      return await slot.chat(system, user, opts);
    } finally {
      this.release(slot);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waiters) w.reject(new SubagentError("worker 池已关闭"));
    this.waiters = [];
    await Promise.all(this.slots.map((s) => s.close().catch(() => undefined)));
  }
}

export function makeClient(cfg: AppConfig): WorkerClient {
  if (cfg.agent.mode === "openai") return new LocalModelClient(cfg.model);
  return WorkerPool.forConfig(cfg);
}
