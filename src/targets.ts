/** 多 web chat 目标分配：按配置 targets 匹配当前打开的页面；缺失 target 跳过不报错（当天只开某平台也能跑）。 */

import type { BrowserConfig } from "./config.ts";
import { BrowserError } from "./errors.ts";

export interface TargetRule {
  id: string;
  browser: BrowserConfig;
}

export interface PageLike {
  url(): string;
  isClosed?(): boolean;
}

export interface ResolvedPage<T extends PageLike = PageLike> {
  id: string;
  page: T;
  browser: BrowserConfig;
}

export function makeTargetId(url: string, used: Set<string>): string {
  let base = "page";
  try {
    const u = new URL(url);
    base = `${u.host}${u.pathname}${u.search}`.replace(/\/+$/, "") || u.host || "page";
  } catch {
    base = "page";
  }
  base = base.replace(/[^A-Za-z0-9._-]/g, "_") || "page";
  let id = base;
  let n = 2;
  while (used.has(id)) id = `${base}#${n++}`;
  used.add(id);
  return id;
}

export function resolveTargetPages<T extends PageLike>(
  pages: T[],
  config: BrowserConfig,
  targets: TargetRule[],
): { matched: Array<ResolvedPage<T>>; missing: string[] } {
  const live = pages.filter((p) => {
    try {
      if (p.isClosed?.()) return false;
      return /^https?:/i.test(p.url());
    } catch {
      return false;
    }
  });
  if (!targets.length) {
    const found = live.filter((p) => !config.page_url_contains || p.url().includes(config.page_url_contains));
    const used = new Set<string>();
    return {
      matched: found.map((page) => ({ id: makeTargetId(page.url(), used), page, browser: config })),
      missing: [],
    };
  }
  for (const p of live) {
    const hits = targets.filter((t) => p.url().includes(t.browser.page_url_contains));
    if (hits.length > 1) {
      throw new BrowserError(`页面同时匹配多个 target（${hits.map((h) => h.id).join(", ")}）: ${p.url()}`);
    }
  }
  const usedPages = new Set<T>();
  const usedIds = new Set<string>();
  const matched: Array<ResolvedPage<T>> = [];
  const missing: string[] = [];
  for (const target of targets) {
    const targetPages = live.filter((p) => p.url().includes(target.browser.page_url_contains) && !usedPages.has(p));
    if (!targetPages.length) {
      missing.push(target.id);
      continue;
    }
    let n = 1;
    for (const page of targetPages) {
      usedPages.add(page);
      let id: string;
      if (!usedIds.has(target.id)) {
        id = target.id;
      } else {
        n = Math.max(n, 2);
        while (usedIds.has(`${target.id}#${n}`)) n += 1;
        id = `${target.id}#${n}`;
      }
      usedIds.add(id);
      matched.push({ id, page, browser: target.browser });
    }
  }
  return { matched, missing };
}

/** 平台级串行锁：同平台（同 host / target 基名）任务轮次串行，跨平台并行。 */
export class KeyedMutex {
  private tails = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const k = key || "default";
    const prev = this.tails.get(k) || Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = prev.then(() => gate, () => gate);
    this.tails.set(k, tail);
    await prev.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(k) === tail) this.tails.delete(k);
    }
  }
}
