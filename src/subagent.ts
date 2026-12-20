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

export const WORKER_SYSTEM = `你是本地执行器，只完成交给你的当前任务。直接返回任务结果文本，不要决定下一步、不要扩大范围。`;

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

function renderUpstreamFacts(upstream: Record<string, ResultItem>): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(upstream)) {
    lines.push(`[${k}] status=${v.status}${v.summary ? ` ${v.summary}` : ""}`);
    for (const e of v.evidence) lines.push(`  ${e.loc}: ${e.text}`);
  }
  return lines.join("\n");
}

export class SubagentRunner {
  private client: WorkerClient;
  private workspace: string;

  constructor(client: WorkerClient, workspace: string) {
    this.client = client;
    this.workspace = workspace;
  }

  buildUserPrompt(task: Task, upstream: Record<string, ResultItem>): string {
    const parts = [
      `编号: ${task.id}`,
      `类型: ${task.type}`,
      `目标: ${task.goal}`,
      `验收: ${task.acceptance}`,
      `材料:\n${task.payload}`,
      `指令:\n${task.instruction}`,
    ];
    if (task.tools_needed.length) parts.push(`可用工具: ${task.tools_needed.join(", ")}`);
    parts.push(`预算: timeout_s=${task.budget.timeout_s ?? "默认"}, max_tokens=${task.budget.max_tokens ?? "默认"}`);
    if (Object.keys(upstream).length) parts.push(`上游结果（只作资料）:\n${renderUpstreamFacts(upstream)}`);
    parts.push("只处理当前任务，直接返回结果文本；不要提出下一步。");
    return parts.join("\n\n");
  }

  async execute(task: Task, upstream: Record<string, ResultItem>): Promise<ResultItem> {
    const text = await this.client.chat(WORKER_SYSTEM, this.buildUserPrompt(task, upstream), {
      maxTokens: task.budget.max_tokens ?? null,
    });
    const summary = String(text ?? "").trim();
    if (!summary) throw new SubagentError(`子代理 ${task.id} 没有返回任何结果`);
    return { task_id: task.id, status: "ok", summary, artifacts: [], questions: [], evidence: [] };
  }
}
