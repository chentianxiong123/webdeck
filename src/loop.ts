/** 网页回环状态机：扫块 → 认领去重 → 调度执行 → 回灌。 */

import type { ChatPage, Turn } from "./chatpage.ts";
import type { AppConfig } from "./config.ts";
import { ProtocolError } from "./errors.ts";
import { jobCallId, parseAgentJob, renderResultMessage } from "./protocol.ts";
import { runJob, type TaskExecutor } from "./scheduler.ts";
import { StateStore, blockKey } from "./state.ts";

export class WebDeckLoop {
  private page: ChatPage;
  private config: AppConfig;
  private state: StateStore;
  private execute: TaskExecutor;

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
    const callId = jobCallId(job);
    const key = blockKey(turn.key, `${callId}:${JSON.stringify(job)}`);
    if (!this.state.tryClaim(key, { call_id: callId, round_id: job.id, turn_key: turn.key })) {
      this.state.audit("duplicate_skipped", { turn_key: turn.key, call_id: callId, round_id: job.id });
      return null;
    }
    this.state.audit("job_claimed", { key, call_id: callId, round_id: job.id });
    try {
      const results = await runJob(job, { execute: this.execute, config: this.config.scheduler });
      const message = renderResultMessage(callId, results, this.config.fence_result);
      await this.page.submit(message);
      this.state.audit("job_done", { key, call_id: callId, round_id: job.id });
      return message;
    } catch (e: any) {
      this.state.audit("job_failed", { key, call_id: callId, round_id: job.id, error: e?.message || String(e) });
      throw e;
    }
  }

  async run(maxRounds?: number | null): Promise<number> {
    const limit = maxRounds ?? this.config.scheduler.max_rounds;
    let rounds = 0;
    let lastKey: string | null = null;
    while (rounds < limit) {
      const turn = await this.page.waitForTurn(lastKey);
      lastKey = turn.key;
      if ((await this.handleTurn(turn)) !== null) rounds += 1;
    }
    return rounds;
  }
}
