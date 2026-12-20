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
  private loader: (mode: string) => Promise<AgentDriver>;
  private driver: AgentDriver | null = null;
  private session: any = null;
  private busy = false;

  constructor(mode: string, driverOpts: any, loader: (mode: string) => Promise<AgentDriver> = getDriver) {
    this.mode = mode;
    this.driverOpts = driverOpts;
    this.loader = loader;
  }

  async chat(system: string, user: string, _opts?: { maxTokens?: number | null }): Promise<string> {
    if (this.busy) throw new SubagentError(`worker ${this.mode} 被重复使用`);
    this.busy = true;
    try {
      if (!this.driver) this.driver = await this.loader(this.mode);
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

export function makeClient(cfg: AppConfig): WorkerClient {
  if (cfg.agent.mode === "openai") return new LocalModelClient(cfg.model);
  return new DriverClient(cfg.agent.mode, buildDriverOptions(cfg));
}
