/** 单任务执行：超时/失败明确返回文本。 */

import type { SchedulerConfig } from "./config.ts";
import type { AgentJob } from "./protocol.ts";

export type TaskExecutor = (task: AgentJob) => Promise<string>;

function withTimeout<T>(p: Promise<T>, timeoutS: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`任务超时（${timeoutS}s）`)), timeoutS * 1000);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

export async function runTask(
  job: AgentJob,
  opts: { execute: TaskExecutor; config: SchedulerConfig },
): Promise<string> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= opts.config.max_retries; attempt += 1) {
    try {
      return await withTimeout(Promise.resolve().then(() => opts.execute(job)), opts.config.timeout_s);
    } catch (e) {
      lastErr = e;
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  return `失败: ${msg}`;
}
