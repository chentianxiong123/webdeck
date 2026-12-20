/** 网页回环状态机：扫块 → 认领去重 → 调度执行 → 回灌。 */

import type { ChatPage, Turn } from "./chatpage.ts";
import type { AppConfig } from "./config.ts";
import { ProtocolError, RateLimitError, SessionLostError } from "./errors.ts";
import { parseAgentJob, renderResultMessage } from "./protocol.ts";
import { runTask, type TaskExecutor } from "./scheduler.ts";
import { StateStore, blockKey } from "./state.ts";
import type { PlatformCooldowns } from "./cooldown.ts";
import { sleep } from "./waiting.ts";

export class WebDeckLoop {
  private page: ChatPage;
  private config: AppConfig;
  private state: StateStore;
  private targetState: StateStore;
  private stateForConversation: ((info: { cid: string; url: string; platform: string }) => StateStore) | null;
  private cooldowns: PlatformCooldowns | null;
  private platformKey: string;
  private execute: TaskExecutor;
  private stopped = false;
  private stopResolve: (() => void) | null = null;
  private restored = false;
  private reminded = new Set<string>();
  private formatReminderCount = 0;
  private roundLock: (<T>(fn: () => Promise<T>) => Promise<T>) | null;
  readonly targetId: string;

  constructor(opts: {
    page: ChatPage;
    config: AppConfig;
    state: StateStore;
    execute: TaskExecutor;
    targetId?: string;
    platform?: string;
    roundLock?: <T>(fn: () => Promise<T>) => Promise<T>;
    stateForConversation?: (info: { cid: string; url: string; platform: string }) => StateStore;
    cooldowns?: PlatformCooldowns;
  }) {
    this.page = opts.page;
    this.config = opts.config;
    this.state = opts.state;
    this.targetState = opts.state;
    this.execute = opts.execute;
    this.targetId = opts.targetId || "";
    this.platformKey = opts.platform || this.targetId.split("#")[0] || "default";
    this.roundLock = opts.roundLock || null;
    this.stateForConversation = opts.stateForConversation || null;
    this.cooldowns = opts.cooldowns || null;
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
    const title = String(turn.text || "").slice(0, 80);
    if (this.targetState !== this.state) {
      // target 状态只记录该 tab 当前看的会话（用于回状态/恢复视图），不是唯一活跃；会话本体状态在各自 conversation 目录
      this.targetState.bindConversation(turn.cid || "", turn.url || "", title);
      this.targetState.touchConversation();
    }
    this.state.bindConversation(turn.cid || "", turn.url || "", title);
    this.state.touchConversation();
  }

  async handleTurn(turn: Turn): Promise<string | null> {
    if (this.stateForConversation && (turn.cid || turn.url)) {
      this.state = this.stateForConversation({
        cid: turn.cid || "",
        url: turn.url || "",
        platform: this.platformKey,
      });
    }
    let job;
    try {
      job = parseAgentJob(turn.text, this.config.fence_job);
    } catch (e: any) {
      if (e instanceof ProtocolError) {
        this.state.audit("protocol_error", { turn_key: turn.key, error: e.message });
        const MAX_FORMAT_REMINDERS = 3;
        if (!this.reminded.has(turn.key)) {
          if (this.formatReminderCount >= MAX_FORMAT_REMINDERS) {
            this.state.audit("format_reminder_limit", { turn_key: turn.key, count: this.formatReminderCount });
            throw new ProtocolError(`格式错误提醒已达上限（${MAX_FORMAT_REMINDERS} 次），停止自动提醒；请人工检查网页输出`);
          }
          this.reminded.add(turn.key);
          this.formatReminderCount += 1;
          const reminder = "上一条任务块格式不对：" + e.message +
            "。请只重新输出一个正确任务块：第一行 ```agentjob，最后一行 ```，块内只写 task = ... 和 scope = ... 两行，不要 JSON、不要解释。";
          const sendReminder = async () => {
            await this.page.submit(reminder);
            if (typeof (this.page as any).waitIdle === "function") await (this.page as any).waitIdle();
          };
          if (this.roundLock) await this.roundLock(sendReminder);
          else await sendReminder();
          this.state.audit("format_reminder_sent", { turn_key: turn.key, count: this.formatReminderCount });
        }
        return null;
      }
      throw e;
    }
    if (turn.cid) {
      try {
        await Promise.resolve((this.page as any).adoptSession?.(turn.cid));
      } catch {
        // adopt 失败不影响后续校验；submit 前 assertSession 仍会拦截
      }
    }
    this.recordTurn(turn);
    if (!job) return null;
    const run = async (): Promise<string | null> => {
    const key = blockKey(turn.key, JSON.stringify(job));
    if (!this.state.tryClaim(key, { turn_key: turn.key })) {
      this.state.audit("duplicate_skipped", { turn_key: turn.key });
      return null;
    }
    if (this.cooldowns?.isCooling(this.platformKey)) {
      const sec = this.cooldowns.remaining(this.platformKey);
      throw new RateLimitError(`平台 ${this.platformKey} 冷却中（剩余 ${sec}s），暂不执行任务`);
    }
    const dailyCount = this.state.getDailyRounds();
    const dailyLimit = this.config.scheduler.max_rounds_per_day;
    if (dailyCount >= dailyLimit) {
      throw new RateLimitError(`今日已执行 ${dailyCount} 轮，达到上限 ${dailyLimit}；请明天再试或人工调整 max_rounds_per_day`);
    }
    this.state.audit("job_claimed", { key });
    try {
      const result = await runTask(job, { execute: this.execute, config: this.config.scheduler });
      const message = renderResultMessage(result, this.config.fence_result, {
        page: this.targetId || undefined,
        agent: (job.agent || "").trim() || "default",
      });
      await this.page.submit(message);
      if (typeof (this.page as any).waitIdle === "function") {
        await (this.page as any).waitIdle();
      }
      this.cooldowns?.clear(this.platformKey);
      this.state.addDailyRound();
      this.state.audit("job_done", { key });
      return message;
    } catch (e: any) {
      const sec = this.config.scheduler.platform_cooldown_s;
      if (sec > 0 && this.platformKey) this.cooldowns?.mark(this.platformKey, sec);
      this.state.audit("job_failed", { key, error: e?.message || String(e) });
      throw e;
    }
    };
    return this.roundLock ? this.roundLock(run) : run();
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
      if ((await this.handleTurn(turn)) !== null) {
        rounds += 1;
        const lo = Math.min(this.config.scheduler.cooldown_min_s, this.config.scheduler.cooldown_max_s);
        const hi = Math.max(this.config.scheduler.cooldown_min_s, this.config.scheduler.cooldown_max_s);
        if (hi > 0) {
          const waitMs = Math.round((lo + Math.random() * (hi - lo)) * 1000);
          if (waitMs > 0) await sleep(waitMs);
        }
      }
    }
    return rounds;
  }
}
