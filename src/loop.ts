/** 网页回环状态机：扫块 → 认领去重 → 调度执行 → 回灌。 */

import type { ChatPage, Turn } from "./chatpage.ts";
import type { AppConfig } from "./config.ts";
import { ProtocolError } from "./errors.ts";
import { parseAgentJob, renderResultMessage } from "./protocol.ts";
import { runJob, type TaskExecutor } from "./scheduler.ts";
import { StateStore, blockKey } from "./state.ts";

export class WebDeckLoop {
  private page: ChatPage;
  private config: AppConfig;
  private state: StateStore;
  private execute: TaskExecutor;
  private stopped = false;
  private stopResolve: (() => void) | null = null;

  constructor(opts: { page: ChatPage; config: AppConfig; state: StateStore; execute: TaskExecutor }) {
    this.page = opts.page;
    this.config = opts.config;
    this.state = opts.state;
    this.execute = opts.execute;
  }

  async handleTurn(turn: Turn): Promise<string | null> {
    let job;
    try {
      job = parseAgentJob(turn.text, this.config.fence_job);
    } catch (e: any) {
      if (e instanceof ProtocolError) {
        this.state.audit("protocol_error", { turn_key: turn.key, error: e.message });
        return null;
      }
      throw e;
    }
    if (!job) return null;
    const key = blockKey(turn.key, `${job.id}:${JSON.stringify(job)}`);
    if (!this.state.tryClaim(key, { id: job.id, turn_key: turn.key })) {
      this.state.audit("duplicate_skipped", { turn_key: turn.key, id: job.id });
      return null;
    }
    this.state.audit("job_claimed", { key, id: job.id });
    try {
      const results = await runJob(job, { execute: this.execute, config: this.config.scheduler });
      const message = renderResultMessage(job.id, results, this.config.fence_result);
      await this.page.submit(message);
      this.state.audit("job_done", { key, id: job.id });
      return message;
    } catch (e: any) {
      this.state.audit("job_failed", { key, id: job.id, error: e?.message || String(e) });
      throw e;
    }
  }

  stop(): void {
    this.stopped = true;
    this.stopResolve?.();
  }

  async run(maxRounds?: number | null): Promise<number> {
    const limit = maxRounds ?? this.config.scheduler.max_rounds;
    let rounds = 0;
    let lastKey: string | null = null;
    while (rounds < limit && !this.stopped) {
      const stopPromise = new Promise<null>((resolve) => {
        if (this.stopped) resolve(null);
        else this.stopResolve = () => resolve(null);
      });
      const turn = await Promise.race([this.page.waitForTurn(lastKey), stopPromise]);
      if (!turn || this.stopped) break;
      lastKey = turn.key;
      if ((await this.handleTurn(turn)) !== null) rounds += 1;
    }
    return rounds;
  }
}
