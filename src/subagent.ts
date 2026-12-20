/** 本地子代理：不约束输出格式，子代理返回什么文本，就原样格式化回 web。
 * 子代理可以是官方 SDK 长命 worker，也可以是 OpenAI 兼容端点单次调用。
 */

import type { ModelConfig } from "./config.ts";
import { SubagentError } from "./errors.ts";
import type { ResultItem, Task } from "./protocol.ts";

/** 最小 worker 接口：一次调用拿到一段结果文本。 */
export interface WorkerClient {
  chat(system: string, user: string, opts?: { maxTokens?: number | null }): Promise<string>;
  close?(): Promise<void>;
}

export const WORKER_SYSTEM = `你是本地执行子代理，只做当前任务，直接返回结果文本；不决定下一步、不扩大范围。`;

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

  buildUserPrompt(task: Task): string {
    const lines = [`编号: ${task.id}`, `类型: ${task.type}`, `目标: ${task.goal}`];
    if (task.acceptance) lines.push(`验收: ${task.acceptance}`);
    if (task.payload) lines.push(`材料: ${task.payload}`);
    if (task.instruction) lines.push(`指令: ${task.instruction}`);
    lines.push("只处理当前任务，直接返回结果文本。");
    return lines.join("\n");
  }

  async execute(task: Task): Promise<ResultItem> {
    const text = await this.client.chat(WORKER_SYSTEM, this.buildUserPrompt(task));
    const summary = String(text ?? "").trim();
    if (!summary) throw new SubagentError(`子代理 ${task.id} 没有返回任何结果`);
    return { task_id: task.id, status: "ok", summary, artifacts: [], questions: [], evidence: [] };
  }
}
