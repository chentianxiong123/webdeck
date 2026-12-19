/** 全仓唯一的等待原语（移植自 AIweb2mcp core/waiting.py）。 */

export const POLL_DELAY = 0.5;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitUntil(
  predicate: () => Promise<boolean>,
  opts: { timeout?: number; stage?: string; pollDelay?: number } = {},
): Promise<void> {
  const timeout = opts.timeout ?? 30;
  const stage = opts.stage ?? "";
  const pollDelay = opts.pollDelay ?? POLL_DELAY;
  const deadline = Date.now() + timeout * 1000;
  for (;;) {
    try {
      if (await predicate()) return;
    } catch {
      // 页面抖动视为尚未就绪；超时仍明确抛错
    }
    if (Date.now() >= deadline) {
      throw new Error(`等待超时（${stage || "未命名等待"}，${timeout.toFixed(0)}s）`);
    }
    await sleep(pollDelay * 1000);
  }
}

export async function settle(page: any, ms: number): Promise<void> {
  await page.waitForTimeout(ms);
}
