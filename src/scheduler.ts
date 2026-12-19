/** 无智力调度器：拓扑分层、扇出、超时、失败占位、按 task_id 归位。 */

import type { SchedulerConfig } from "./config.ts";
import { ProtocolError } from "./errors.ts";
import type { AgentJob, ResultItem, Task } from "./protocol.ts";

export type TaskExecutor = (task: Task, upstream: Record<string, ResultItem>) => Promise<ResultItem>;

export const OK_STATUSES = new Set(["found", "not_found", "ok"]);

export function topoLayers(tasks: Task[]): Task[][] {
  const byId = new Map<string, Task>();
  for (const t of tasks) {
    if (byId.has(t.id)) throw new ProtocolError("任务 id 重复");
    byId.set(t.id, t);
  }
  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const t of tasks) {
    inDegree.set(t.id, t.depends_on.length);
    for (const dep of t.depends_on) {
      if (!byId.has(dep)) throw new ProtocolError(`任务 ${t.id} 依赖未知任务 ${dep}`);
      const arr = children.get(dep) || [];
      arr.push(t.id);
      children.set(dep, arr);
    }
  }
  const layers: Task[][] = [];
  let ready = tasks.filter((t) => (inDegree.get(t.id) || 0) === 0).map((t) => t.id);
  let processed = 0;
  while (ready.length) {
    layers.push(ready.map((id) => byId.get(id)!));
    processed += ready.length;
    const next: string[] = [];
    for (const id of ready) {
      for (const child of children.get(id) || []) {
        const d = (inDegree.get(child) || 0) - 1;
        inDegree.set(child, d);
        if (d === 0) next.push(child);
      }
    }
    ready = next;
  }
  if (processed !== tasks.length) throw new ProtocolError("任务依赖存在环");
  return layers;
}

export function shouldDelegate(task: Task): boolean {
  return Boolean(task.delegate) && task.difficulty !== "hard";
}

class Semaphore {
  private active = 0;
  private queue: Array<() => void> = [];
  private limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  async acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => this.queue.push(resolve));
    this.active += 1;
  }
  release(): void {
    this.active -= 1;
    const next = this.queue.shift();
    if (next) next();
  }
}

function withTimeout<T>(p: Promise<T>, timeoutS: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`__TIMEOUT__:${timeoutS}s`)), timeoutS * 1000);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export async function runJob(
  job: AgentJob,
  opts: { execute: TaskExecutor; config: SchedulerConfig },
): Promise<ResultItem[]> {
  const { execute, config } = opts;
  const layers = topoLayers(job.jobs);
  const results = new Map<string, ResultItem>();
  const sem = new Semaphore(config.max_concurrency);

  async function runOne(task: Task, upstream: Record<string, ResultItem>): Promise<ResultItem> {
    const timeoutS = task.budget.timeout_s ?? config.timeout_s;
    const retries = task.budget.max_retries ?? config.max_retries;
    let lastErr: unknown = null;
    await sem.acquire();
    try {
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
          const item = await withTimeout(Promise.resolve().then(() => execute(task, upstream)), timeoutS);
          if (item.task_id !== task.id) {
            return {
              task_id: task.id,
              status: "error",
              summary: `执行器返回的 task_id 不匹配: ${item.task_id}`,
              artifacts: [],
              questions: [],
              evidence: [],
            };
          }
          return item;
        } catch (e) {
          lastErr = e;
        }
      }
    } finally {
      sem.release();
    }
    const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
    const status = msg.startsWith("__TIMEOUT__") ? "timeout" : "error";
    return { task_id: task.id, status, summary: msg.slice(0, 500), artifacts: [], questions: [], evidence: [] };
  }

  for (const layer of layers) {
    const runnable: Array<{ task: Task; upstream: Record<string, ResultItem> }> = [];
    for (const task of layer) {
      if (!shouldDelegate(task)) {
        results.set(task.id, {
          task_id: task.id,
          status: "deferred",
          summary: "delegate=false 或 difficulty=hard，留给大脑自行处理",
          artifacts: [],
          questions: [],
          evidence: [],
        });
        continue;
      }
      const missing = task.depends_on.filter((d) => !OK_STATUSES.has(results.get(d)!.status));
      if (missing.length) {
        results.set(task.id, {
          task_id: task.id,
          status: "blocked",
          summary: `依赖未完成: ${missing.join(", ")}`,
          artifacts: [],
          questions: [],
          evidence: [],
        });
        continue;
      }
      const upstream: Record<string, ResultItem> = {};
      for (const d of task.depends_on) upstream[d] = results.get(d)!;
      runnable.push({ task, upstream });
    }
    if (runnable.length) {
      const items = await Promise.all(runnable.map(({ task, upstream }) => runOne(task, upstream)));
      for (const item of items) results.set(item.task_id, item);
    }
  }
  return job.jobs.map((t) => results.get(t.id)!);
}
