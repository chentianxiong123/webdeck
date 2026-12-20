/** 多 web chat 页共存：每个页面独立 loop/state/续接，回灌严格回原页面；任务可指定下游 agent。 */

import path from "node:path";
import type { ChatPage, Turn } from "./chatpage.ts";
import type { AppConfig } from "./config.ts";
import { WebDeckError } from "./errors.ts";
import { WebDeckLoop } from "./loop.ts";
import type { TaskExecutor } from "./scheduler.ts";
import { StateStore } from "./state.ts";
import { KeyedMutex } from "./targets.ts";
import { conversationStore } from "./conversation_state.ts";
import { PlatformCooldowns } from "./cooldown.ts";

export interface TargetSpec {
  id: string;
  chat: ChatPage;
  /** 平台串行键（同平台多 tab 串行、不同平台并行）；缺省取 target id 的 # 前缀 */
  platform?: string;
}

interface TargetEntry {
  id: string;
  chat: ChatPage;
  state: StateStore;
  loop: WebDeckLoop;
}

function safeDirName(id: string): string {
  const s = id.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_");
  return s || "target";
}

export class MultiLoopRunner {
  private entries: TargetEntry[] = [];
  private byId = new Map<string, TargetEntry>();

  constructor(opts: { targets: TargetSpec[]; config: AppConfig; execute: TaskExecutor }) {
    if (!opts.targets.length) throw new WebDeckError("至少需要一个 web chat 目标页面");
    const locks = new KeyedMutex();
    const cooldowns = new PlatformCooldowns();
    for (const spec of opts.targets) {
      if (!spec.id) throw new WebDeckError("target id 不能为空");
      if (this.byId.has(spec.id)) throw new WebDeckError(`target id 重复: ${spec.id}`);
      const state = new StateStore(path.join(opts.config.state_dir, "targets", safeDirName(spec.id)));
      const platform = spec.platform || spec.id.split("#")[0];
      const loop = new WebDeckLoop({
        page: spec.chat,
        config: opts.config,
        state,
        execute: opts.execute,
        targetId: spec.id,
        platform,
        roundLock: (fn) => locks.run(platform, fn),
        stateForConversation: (info) => conversationStore(opts.config, platform, info),
        cooldowns,
      });
      const entry: TargetEntry = { id: spec.id, chat: spec.chat, state, loop };
      this.entries.push(entry);
      this.byId.set(spec.id, entry);
    }
  }

  targetIds(): string[] {
    return this.entries.map((e) => e.id);
  }

  status(): Array<{ id: string; cid: string; calls: number }> {
    return this.entries.map((e) => {
      const conv = e.state.getConversation();
      return { id: e.id, cid: conv?.cid || "", calls: Number(conv?.calls || 0) };
    });
  }

  async handleTurn(targetId: string, turn: Turn): Promise<string | null> {
    const entry = this.byId.get(targetId);
    if (!entry) throw new WebDeckError(`未知 target: ${targetId}（可用: ${this.targetIds().join(", ")}）`);
    return entry.loop.handleTurn(turn);
  }

  async run(maxRounds?: number | null): Promise<Record<string, number>> {
    const settled = await Promise.allSettled(
      this.entries.map(async (e) => [e.id, await e.loop.run(maxRounds)] as const),
    );
    const out: Record<string, number> = {};
    const errors: string[] = [];
    for (let i = 0; i < settled.length; i += 1) {
      const r = settled[i];
      const id = this.entries[i].id;
      if (r.status === "fulfilled") out[id] = r.value[1];
      else errors.push(`${id}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
    }
    if (errors.length) {
      this.stop();
      throw new WebDeckError(`多目标执行失败: ${errors.join("; ")}`);
    }
    return out;
  }

  stop(): void {
    for (const e of this.entries) e.loop.stop();
  }
}
