/** 动态多 tab 管理：按当前实际打开的 web chat 页自动挂载/卸载；当天只开某平台也能跑，后开新平台自动接管。 */

import path from "node:path";
import type { CdpPages } from "./browser.ts";
import type { AppConfig, BrowserConfig } from "./config.ts";
import { PlaywrightChatPage, type ChatPage, type Turn } from "./chatpage.ts";
import { WebDeckLoop } from "./loop.ts";
import type { TaskExecutor } from "./scheduler.ts";
import { StateStore } from "./state.ts";
import { KeyedMutex, resolveTargetPages } from "./targets.ts";
import { conversationStore } from "./conversation_state.ts";
import { PlatformCooldowns } from "./cooldown.ts";

function safeDirName(id: string): string {
  const s = id.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_");
  return s || "target";
}

export interface SupervisorOptions {
  config: AppConfig;
  group: CdpPages;
  execute: TaskExecutor;
  makeChat?: (page: any, browser: BrowserConfig) => ChatPage;
  pollIntervalMs?: number;
  /** 每目标跑多少轮；默认 Infinity（常驻）；到 max_rounds 的 CLI 模式可传数字 */
  maxRounds?: number | null;
}

interface Entry {
  id: string;
  page: any;
  chat: ChatPage;
  state: StateStore;
  loop: WebDeckLoop;
  running: boolean;
  rounds: number;
  error: string;
}

export class TabSupervisor {
  private config: AppConfig;
  private group: CdpPages;
  private execute: TaskExecutor;
  private makeChat: (page: any, browser: BrowserConfig) => ChatPage;
  private pollIntervalMs: number;
  private limit: number;
  private entries = new Map<string, Entry>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private missing: string[] = [];
  private lastError = "";
  private paused = new Set<string>();
  private locks = new KeyedMutex();
  private cooldowns = new PlatformCooldowns();
  private platforms = new Set<string>();

  constructor(opts: SupervisorOptions) {
    this.config = opts.config;
    this.group = opts.group;
    this.execute = opts.execute;
    this.makeChat = opts.makeChat || ((page, browser) => new PlaywrightChatPage(page, browser));
    this.pollIntervalMs = opts.pollIntervalMs ?? 1500;
    this.limit = opts.maxRounds == null ? Number.POSITIVE_INFINITY : opts.maxRounds;
  }

  private platformKey(page: any, fallback: string): string {
    try {
      return new URL(page.url()).host || fallback;
    } catch {
      return fallback;
    }
  }

  private currentPages(): any[] {
    const contexts = this.group.browser.contexts();
    const out: any[] = [];
    for (const ctx of contexts) {
      for (const p of ctx.pages()) {
        try {
          if (!p.isClosed?.()) out.push(p);
        } catch {
          // 页面已崩溃/销毁，跳过
        }
      }
    }
    return out;
  }

  /** 重新对齐当前打开的页面：新页挂载、关掉的页卸载；配置了但当前没开的 target 只记录 missing，不报错。 */
  async reconcile(): Promise<{ attached: string[]; detached: string[]; missing: string[] }> {
    if (this.stopped) return { attached: [], detached: [], missing: [] };
    const pages = this.currentPages();
    const { matched, missing } = resolveTargetPages(pages, this.config.browser, this.config.targets);
    this.missing = missing;
    const wanted = new Map(matched.map((m) => [m.id, m]));
    const attached: string[] = [];
    const detached: string[] = [];
    for (const [id, entry] of [...this.entries.entries()]) {
      const want = wanted.get(id);
      if (!want || want.page !== entry.page || this.paused.has(id)) {
        entry.loop.stop();
        this.entries.delete(id);
        detached.push(id);
      }
    }
    for (const item of matched) {
      if (this.paused.has(item.id)) continue;
      if (this.entries.has(item.id)) continue;
      const state = new StateStore(path.join(this.config.state_dir, "targets", safeDirName(item.id)));
      const chat = this.makeChat(item.page, item.browser);
      const platform = this.platformKey(item.page, item.id.split("#")[0]);
      this.platforms.add(platform);
      const loop = new WebDeckLoop({
        page: chat,
        config: this.config,
        state,
        execute: this.execute,
        targetId: item.id,
        platform,
        roundLock: (fn) => this.locks.run(platform, fn),
        stateForConversation: (info) => conversationStore(this.config, platform, info),
        cooldowns: this.cooldowns,
      });
      const entry: Entry = { id: item.id, page: item.page, chat, state, loop, running: true, rounds: 0, error: "" };
      this.entries.set(item.id, entry);
      attached.push(item.id);
      loop.run(this.limit)
        .then((n) => { entry.rounds = n; })
        .catch((e: any) => { entry.error = e?.message || String(e); this.lastError = `${item.id}: ${entry.error}`; })
        .finally(() => { entry.running = false; });
    }
    return { attached, detached, missing };
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.reconcile();
    if (!this.timer) {
      this.timer = setInterval(() => {
        void this.reconcile().catch((e: any) => { this.lastError = e?.message || String(e); });
      }, this.pollIntervalMs);
    }
  }

  status(): Array<{ id: string; cid: string; calls: number; running: boolean; rounds: number; error: string }> {
    return [...this.entries.values()].map((e) => {
      const conv = e.state.getConversation();
      return {
        id: e.id,
        cid: conv?.cid || "",
        calls: Number(conv?.calls || 0),
        running: e.running,
        rounds: e.rounds,
        error: e.error,
      };
    });
  }

  missingTargets(): string[] {
    return [...this.missing];
  }

  pausedTargets(): string[] {
    return [...this.paused];
  }

  pause(id: string): void {
    this.paused.add(id);
    const e = this.entries.get(id);
    if (e) {
      e.loop.stop();
      this.entries.delete(id);
    }
  }

  resume(id: string): void {
    this.paused.delete(id);
  }

  cooldownStatus(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const p of this.platforms) {
      const sec = this.cooldowns.remaining(p);
      if (sec > 0) out[p] = sec;
    }
    return out;
  }

  getLastError(): string {
    return this.lastError;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const e of this.entries.values()) e.loop.stop();
  }
}
