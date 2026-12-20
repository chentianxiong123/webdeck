/** 平台级错误冷却（对齐 AIweb2mcp Scheduler Cooldown）：某平台报错后短时间内不再打它。 */

export class PlatformCooldowns {
  private now: () => number;
  private until = new Map<string, number>();

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  mark(platform: string, seconds: number): void {
    if (!platform || seconds <= 0) return;
    this.until.set(platform, this.now() + seconds * 1000);
  }

  clear(platform: string): void {
    this.until.delete(platform);
  }

  remaining(platform: string): number {
    const t = this.until.get(platform);
    if (!t) return 0;
    const rem = Math.ceil((t - this.now()) / 1000);
    if (rem <= 0) {
      this.until.delete(platform);
      return 0;
    }
    return rem;
  }

  isCooling(platform: string): boolean {
    return this.remaining(platform) > 0;
  }

  status(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const p of [...this.until.keys()]) {
      const rem = this.remaining(p);
      if (rem > 0) out[p] = rem;
    }
    return out;
  }
}
