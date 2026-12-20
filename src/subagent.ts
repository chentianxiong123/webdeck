/** 本地子代理：不约束输出格式，子代理返回什么文本，就原样格式化回 web。
 * 子代理可以是官方 SDK 长命 worker，也可以是 OpenAI 兼容端点单次调用。
 */

import type { ModelConfig } from "./config.ts";
import { SubagentError } from "./errors.ts";

/** 最小 worker 接口：一次调用拿到一段结果文本。 */
export interface WorkerClient {
  chat(system: string, user: string, opts?: { maxTokens?: number | null }): Promise<string>;
  close?(): Promise<void>;
}

export class LocalModelClient implements WorkerClient {
  private config: ModelConfig;
  constructor(config: ModelConfig) {
    this.config = config;
  }

  async chat(system: string, user: string, opts: { maxTokens?: number | null } = {}): Promise<string> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.config.api_key) headers.Authorization = `Bearer ${this.config.api_key}`;
    const payload: Record<string, any> = {
      model: this.config.model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature: this.config.temperature,
    };
    if (opts.maxTokens != null) payload.max_tokens = opts.maxTokens;
    let resp: Response;
    try {
      resp = await fetch(`${this.config.base_url.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.config.timeout_s * 1000),
      });
    } catch (e: any) {
      throw new SubagentError(`本地模型请求失败: ${e?.message || e}`);
    }
    const text = await resp.text();
    if (resp.status !== 200) throw new SubagentError(`本地模型返回 ${resp.status}: ${text.slice(0, 300)}`);
    let content: unknown;
    try {
      content = JSON.parse(text).choices[0].message.content;
    } catch {
      throw new SubagentError(`本地模型响应格式非法: ${text.slice(0, 300)}`);
    }
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content.map((b: any) => (typeof b === "string" ? b : b?.text || "")).filter(Boolean).join("\n");
    }
    throw new SubagentError("本地模型返回内容为空或不是文本");
  }

  async close(): Promise<void> {}
}

export class SubagentRunner {
  private client: WorkerClient;
  private workspace: string;

  constructor(client: WorkerClient, workspace: string) {
    this.client = client;
    this.workspace = workspace;
  }

  buildUserPrompt(task: { task: string; scope: string }): string {
    return task.scope ? `任务: ${task.task}\n范围: ${task.scope}` : `任务: ${task.task}`;
  }

  async execute(task: { task: string; scope: string }): Promise<string> {
    const text = await this.client.chat("", this.buildUserPrompt(task));
    const out = String(text ?? "").trim();
    if (!out) throw new SubagentError("子代理没有返回结果");
    return out;
  }
}
