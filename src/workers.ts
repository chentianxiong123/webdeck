/** 多 agent 执行器：default + [agents.*] 各自独立长命 worker；同 agent 串行、不同 agent 并行。 */

import path from "node:path";
import type { AgentConfig, AppConfig, ModelConfig } from "./config.ts";
import { getDriver, type AgentDriver } from "./drivers/index.ts";
import { LocalModelClient, SubagentRunner, type WorkerClient } from "./subagent.ts";
import { SubagentError } from "./errors.ts";
import type { AgentJobInput } from "./protocol.ts";

export function buildDriverOptionsFor(agent: AgentConfig, workspace: string, stateDir: string, name = "default"): any {
  const a = agent;
  const baseSandbox = a.sandbox_dir || path.join(stateDir, "sandbox");
  const sandbox = a.sandbox
    ? path.resolve(name === "default" ? baseSandbox : path.join(baseSandbox, name))
    : undefined;
  const env: Record<string, string> = { ...a.env };
  if (a.codex_home) env.CODEX_HOME = a.codex_home;
  return {
    cwd: workspace,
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

export function buildDriverOptions(cfg: AppConfig): any {
  return buildDriverOptionsFor(cfg.agent, cfg.workspace, cfg.state_dir, "default");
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

function createWorkerClient(cfg: AppConfig, name: string, agent: AgentConfig): WorkerClient {
  if (agent.mode === "openai") {
    const model: ModelConfig = {
      ...cfg.model,
      base_url: agent.base_url || cfg.model.base_url,
      api_key: agent.api_key || cfg.model.api_key,
      model: agent.model || cfg.model.model,
      timeout_s: agent.request_timeout_s ?? cfg.model.timeout_s,
    };
    return new LocalModelClient(model);
  }
  return new DriverClient(agent.mode, buildDriverOptionsFor(agent, cfg.workspace, cfg.state_dir, name));
}

interface AgentEntry {
  name: string;
  client: WorkerClient;
  runner: SubagentRunner;
  chain: Promise<void>;
  ephemeral: boolean;
}

export class AgentPool {
  private entries = new Map<string, AgentEntry>();

  constructor(cfg: AppConfig, injected: Record<string, WorkerClient> = {}) {
    const specs: Array<[string, AgentConfig]> = [["default", cfg.agent], ...Object.entries(cfg.agents || {})];
    for (const [name, agent] of specs) {
      const client = injected[name] ?? createWorkerClient(cfg, name, agent);
      this.entries.set(name, {
        name,
        client,
        runner: new SubagentRunner(client, cfg.workspace),
        chain: Promise.resolve(),
        ephemeral: agent.session_mode === "ephemeral",
      });
    }
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  async run(task: AgentJobInput): Promise<string> {
    const name = (task.agent || "").trim() || "default";
    const entry = this.entries.get(name);
    if (!entry) {
      throw new SubagentError(`未知 agent: ${name}（可用: ${this.names().join(", ")}）`);
    }
    const job = entry.chain.then(
      () => entry.runner.execute({ task: task.task, scope: task.scope || "" }),
      () => entry.runner.execute({ task: task.task, scope: task.scope || "" }),
    );
    entry.chain = job.then(() => undefined, () => undefined);
    if (entry.ephemeral) {
      return job.finally(() => {
        void Promise.resolve(entry.client.close?.()).catch(() => undefined);
      });
    }
    return job;
  }

  async close(): Promise<void> {
    await Promise.all([...this.entries.values()].map((e) => Promise.resolve(e.client.close?.()).catch(() => undefined)));
  }
}

export function makePool(cfg: AppConfig, injected: Record<string, WorkerClient> = {}): AgentPool {
  return new AgentPool(cfg, injected);
}

export function makeClient(cfg: AppConfig): WorkerClient {
  if (cfg.agent.mode === "openai") return new LocalModelClient(cfg.model);
  return new DriverClient(cfg.agent.mode, buildDriverOptions(cfg));
}
