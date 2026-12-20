/** 无智力调度器：单任务超时/失败占位/重试。 */

import type { SchedulerConfig } from "./config.ts";
import type { ResultItem, Task } from "./protocol.ts";

export type TaskExecutor = (task: Task, upstream: Record<string, ResultItem>) => Promise<ResultItem>;

function withTimeout<T>(p: Promise<T>, timeoutS: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`__TIMEOUT__:${timeoutS}s`)), timeoutS * 1000);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

export async function runTask(
  job: Task,
  opts: { execute: TaskExecutor; config: SchedulerConfig },
): Promise<ResultItem> {
  const { execute, config } = opts;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= config.max_retries; attempt += 1) {
    try {
      const item = await withTimeout(Promise.resolve().then(() => execute(job, {})), config.timeout_s);
      if (item.task_id !== job.id) {
        return { task_id: job.id, status: "error", summary: `结果编号不匹配: ${item.task_id}`, artifacts: [], questions: [], evidence: [] };
      }
      return item;
    } catch (e) {
      lastErr = e;
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  const status = msg.startsWith("__TIMEOUT__") ? "timeout" : "error";
  return { task_id: job.id, status, summary: msg.slice(0, 500), artifacts: [], questions: [], evidence: [] };
}
