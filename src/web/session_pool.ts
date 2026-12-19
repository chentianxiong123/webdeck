export interface TrackedIdleEntry {
  readonly key: string;
  readonly activeTasks: number;
  readonly lastActivityAtMs: number;
}

export interface IdleEvictionTrackerOptions {
  readonly idleTimeoutMs: number;
  readonly now?: (() => number) | undefined;
  readonly checkIntervalMs?: number | undefined;
  readonly onEvict: (key: string) => Promise<void> | void;
}

interface MutableIdleEntry {
  activeTasks: number;
  lastActivityAtMs: number;
}

const DEFAULT_CHECK_INTERVAL_MS = 30_000;

/**
 * 按 sessionId 隔离的并发任务调度队列：
 * - 同一 sessionId 严格按 FIFO 顺序串行执行，避免同一浏览器标签页并发写入冲突；
 * - 不同 sessionId 互不阻塞，支持在多个标签页中并行执行；
 * - 单次任务抛错后自动清理链尾状态，保证后续排队任务正常继续执行。
 */
export class SessionTaskQueue {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly pendingCounts = new Map<string, number>();

  public enqueue<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const prevCount = this.pendingCounts.get(sessionId) ?? 0;
    this.pendingCounts.set(sessionId, prevCount + 1);

    const prevTail = this.tails.get(sessionId) ?? Promise.resolve();
    const resultPromise = prevTail.then(() => task());
    const nextTail = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(sessionId, nextTail);

    void nextTail.finally(() => {
      const currentCount = (this.pendingCounts.get(sessionId) ?? 1) - 1;
      if (currentCount <= 0) {
        this.pendingCounts.delete(sessionId);
        if (this.tails.get(sessionId) === nextTail) {
          this.tails.delete(sessionId);
        }
      } else {
        this.pendingCounts.set(sessionId, currentCount);
      }
    });

    return resultPromise;
  }

  public getPendingCount(sessionId: string): number {
    return this.pendingCounts.get(sessionId) ?? 0;
  }

  public isSessionBusy(sessionId: string): boolean {
    return this.getPendingCount(sessionId) > 0;
  }

  public getTotalPendingCount(): number {
    let total = 0;
    for (const count of this.pendingCounts.values()) {
      total += count;
    }
    return total;
  }

  public getActiveSessionIds(): string[] {
    return [...this.pendingCounts.keys()];
  }
}

/**
 * 浏览器实例空闲超时回收追踪器（支持注入时钟便于纯单测验证）：
 * 仅回收 activeTasks === 0 且静默时长达到 idleTimeoutMs 的实例，绝不中断运行中的任务。
 */
export class IdleEvictionTracker {
  private idleTimeoutMs: number;
  private readonly now: () => number;
  private readonly checkIntervalMs: number;
  private readonly onEvict: (key: string) => Promise<void> | void;
  private readonly entries = new Map<string, MutableIdleEntry>();
  private readonly evictingKeys = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;

  public constructor(options: IdleEvictionTrackerOptions) {
    this.idleTimeoutMs = Math.max(1, options.idleTimeoutMs);
    this.now = options.now ?? (() => Date.now());
    this.checkIntervalMs = Math.max(100, options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS);
    this.onEvict = options.onEvict;
  }

  public setIdleTimeoutMs(timeoutMs: number): void {
    this.idleTimeoutMs = Math.max(1, timeoutMs);
  }

  public getIdleTimeoutMs(): number {
    return this.idleTimeoutMs;
  }

  public register(key: string): void {
    if (!this.entries.has(key)) {
      this.entries.set(key, {
        activeTasks: 0,
        lastActivityAtMs: this.now(),
      });
    }
  }

  public touch(key: string): void {
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      existing.lastActivityAtMs = this.now();
      return;
    }
    this.entries.set(key, {
      activeTasks: 0,
      lastActivityAtMs: this.now(),
    });
  }

  public markBusy(key: string): void {
    const timestamp = this.now();
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      existing.activeTasks += 1;
      existing.lastActivityAtMs = timestamp;
      return;
    }
    this.entries.set(key, {
      activeTasks: 1,
      lastActivityAtMs: timestamp,
    });
  }

  public markIdle(key: string): void {
    const existing = this.entries.get(key);
    if (existing === undefined) {
      return;
    }
    existing.activeTasks = Math.max(0, existing.activeTasks - 1);
    existing.lastActivityAtMs = this.now();
  }

  public unregister(key: string): void {
    this.entries.delete(key);
  }

  public getEntry(key: string): TrackedIdleEntry | null {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return null;
    }
    return {
      key,
      activeTasks: entry.activeTasks,
      lastActivityAtMs: entry.lastActivityAtMs,
    };
  }

  public findExpiredKeys(referenceNowMs = this.now()): string[] {
    const expired: string[] = [];
    for (const [key, entry] of this.entries) {
      if (entry.activeTasks > 0 || this.evictingKeys.has(key)) {
        continue;
      }
      if (referenceNowMs - entry.lastActivityAtMs >= this.idleTimeoutMs) {
        expired.push(key);
      }
    }
    return expired;
  }

  public async evictExpired(referenceNowMs = this.now()): Promise<string[]> {
    const candidates = this.findExpiredKeys(referenceNowMs);
    const evicted: string[] = [];

    for (const key of candidates) {
      const current = this.entries.get(key);
      if (current === undefined || current.activeTasks > 0 || this.evictingKeys.has(key)) {
        continue;
      }

      this.evictingKeys.add(key);
      try {
        await this.onEvict(key);
        const after = this.entries.get(key);
        if (after !== undefined && after.activeTasks === 0) {
          this.entries.delete(key);
        }
        evicted.push(key);
      } finally {
        this.evictingKeys.delete(key);
      }
    }

    return evicted;
  }

  public start(): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setInterval(() => {
      void this.evictExpired().catch(() => undefined);
    }, this.checkIntervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
