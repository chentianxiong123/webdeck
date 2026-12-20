/** 网页回环状态机：扫块 → 认领去重 → 调度执行 → 回灌。 */

import type { ChatPage, Turn } from "./chatpage.ts";
import type { AppConfig } from "./config.ts";
import { ProtocolError, SessionLostError } from "./errors.ts";
import { parseAgentJob, renderResultMessage } from "./protocol.ts";
import { runTask, type TaskExecutor } from "./scheduler.ts";
import { StateStore, blockKey } from "./state.ts";

export class WebDeckLoop {
  private page: ChatPage;
  private config: AppConfig;
  private state: StateStore;
  private execute: TaskExecutor;
  private stopped = false;
  private stopResolve: (() => void) | null = null;
  private restored = false;
  private reminded = new Set<string>();

  constructor(opts: { page: ChatPage; config: AppConfig; state: StateStore; execute: TaskExecutor }) {
    this.page = opts.page;
    this.config = opts.config;
    this.state = opts.state;
    this.execute = opts.execute;
  }

  private async restoreConversation(): Promise<void> {
    const conv = this.state.getConversation();
    if (!conv) return;
    if (conv.calls >= 1 && !conv.cid && !conv.url) {
      throw new SessionLostError(
        "已有提问记录但未绑定会话（cid/url 为空），拒绝新开会话以免刷爆账号；请清理 state/conversation.json 后重新开始",
      );
    }
    if ((conv.cid || conv.url) && typeof (this.page as any).resume === "function") {
      await (this.page as any).resume({ cid: conv.cid, url: conv.url });
    }
  }

  private recordTurn(turn: Turn): void {
    if (!turn.cid && !turn.url) return;
    this.state.bindConversation(turn.cid || "", turn.url || "", String(turn.text || "").slice(0, 80));
    this.state.touchConversation();
  }

  async handleTurn(turn: Turn): Promise<string | null> {
    let job;
    try {
      job = parseAgentJob(turn.text, this.config.fence_job);
    } catch (e: any) {
      if (e instanceof ProtocolError) {
        this.state.audit("protocol_error", { turn_key: turn.key, error: e.message });
        if (!this.reminded.has(turn.key)) {
          this.reminded.add(turn.key);
          const reminder = "上一条任务块格式不对：" + e.message +
            "。请只重新输出一个正确任务块：第一行 ```agentjob，最后一行 ```，块内只写 task = ... 和 scope = ... 两行，不要 JSON、不要解释。";
          await this.page.submit(reminder);
          this.state.audit("format_reminder_sent", { turn_key: turn.key });
        }
        return null;
      }
      throw e;
    }
    this.recordTurn(turn);
    if (!job) return null;
    const key = blockKey(turn.key, JSON.stringify(job));
    if (!this.state.tryClaim(key, { turn_key: turn.key })) {
      this.state.audit("duplicate_skipped", { turn_key: turn.key });
      return null;
    }
    this.state.audit("job_claimed", { key });
    try {
      const result = await runTask(job, { execute: this.execute, config: this.config.scheduler });
      const message = renderResultMessage(result, this.config.fence_result);
      await this.page.submit(message);
      this.state.audit("job_done", { key });
      return message;
    } catch (e: any) {
      this.state.audit("job_failed", { key, error: e?.message || String(e) });
      throw e;
    }
  }

  stop(): void {
    this.stopped = true;
    this.stopResolve?.();
  }

  async run(maxRounds?: number | null): Promise<number> {
    if (!this.restored) {
      this.restored = true;
      await this.restoreConversation();
    }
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
