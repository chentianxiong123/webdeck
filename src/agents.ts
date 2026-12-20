/** 本地子代理客户端工厂：LocalModelClient（openai）或 五家官方 SDK Driver。 */

import path from "node:path";
import type { AppConfig } from "./config.ts";
import { getDriver } from "./drivers/index.ts";
import { LocalModelClient, parseModelOutput, type ChatClient } from "./subagent.ts";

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

export class DriverClient implements ChatClient {
  private mode: string;
  private driverOpts: any;
  constructor(mode: string, driverOpts: any) {
    this.mode = mode;
    this.driverOpts = driverOpts;
  }

  async chat(system: string, user: string): Promise<Record<string, any>> {
    const driver = await getDriver(this.mode);
    const prompt = `${system}\n\n${user}\n\n只输出自研行式结果块（begin subagent output ... end subagent output），禁止 JSON，不要解释。`;
    const session = await driver.create(this.driverOpts);
    try {
      const reply = await driver.drive(session, prompt);
      return parseModelOutput(reply);
    } finally {
      await Promise.resolve(driver.dispose(session)).catch(() => undefined);
    }
  }

  async close(): Promise<void> {}
}

export function makeClient(cfg: AppConfig): ChatClient {
  if (cfg.agent.mode === "openai") return new LocalModelClient(cfg.model);
  return new DriverClient(cfg.agent.mode, buildDriverOptions(cfg));
}
