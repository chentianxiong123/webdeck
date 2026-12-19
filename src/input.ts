/** 拟人输入（移植自 AIweb2mcp core/async_driver.py）。 */

import { AsyncLocalStorage } from "node:async_hooks";
import { UploadError } from "./errors.ts";
import { sleep } from "./waiting.ts";

export class ReentrantLock {
  private tail: Promise<void> = Promise.resolve();
  private als = new AsyncLocalStorage<boolean>();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.als.getStore()) return fn();
    const run = () => this.als.run(true, fn);
    const p = this.tail.then(run, run);
    this.tail = p.then(() => undefined, () => undefined);
    return p;
  }
}

const inputLock = new ReentrantLock();
export function withInputGuard<T>(fn: () => Promise<T>): Promise<T> {
  return inputLock.run(fn);
}

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export async function humanClick(page: any, box: any): Promise<void> {
  return withInputGuard(async () => {
    try {
      await page.bringToFront();
      const bb = await box.boundingBox();
      if (!bb) {
        await box.click();
        return;
      }
      const tx = bb.x + bb.width / 2;
      const ty = bb.y + bb.height / 2;
      const cdp = await page.context().newCDPSession(page);
      const x = tx + randInt(-120, 120);
      const y = ty + randInt(-80, 80);
      const steps = randInt(12, 22);
      for (let i = 1; i <= steps; i += 1) {
        const t = i / steps;
        const ease = 1 - Math.pow(1 - t, 3);
        const cx = x + (tx - x) * ease + (Math.random() * 3 - 1.5);
        const cy = y + (ty - y) * ease + (Math.random() * 3 - 1.5);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cx, y: cy });
        await sleep(randInt(8, 20));
      }
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: tx, y: ty });
    } catch {
      // 轨迹失败仍尝试普通点击
    }
    try {
      await box.click({ timeout: 8000 });
    } catch {
      try {
        await box.scrollIntoViewIfNeeded({ timeout: 3000 });
        const bb = await box.boundingBox();
        if (bb) {
          const tx = bb.x + bb.width / 2;
          const ty = bb.y + bb.height / 2;
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Input.dispatchMouseEvent", {
            type: "mousePressed", x: tx, y: ty, button: "left", clickCount: 1,
          });
          await sleep(randInt(30, 80));
          await cdp.send("Input.dispatchMouseEvent", {
            type: "mouseReleased", x: tx, y: ty, button: "left", clickCount: 1,
          });
        }
      } catch {
        // 同坐标兜底也失败：保持静默，调用方后续校验
      }
    }
  });
}

export async function humanType(
  box: any,
  text: string,
  opts: { delay_min_ms?: number; delay_max_ms?: number } = {},
): Promise<void> {
  const lo = opts.delay_min_ms ?? 45;
  const hi = opts.delay_max_ms ?? 180;
  for (const ch of text) {
    await box.pressSequentially(ch, { delay: randInt(lo, hi) });
    const r = Math.random();
    if (r < 0.08) {
      await sleep(250 + Math.random() * 450);
    } else if ("，。！？、；：,.!?;:".includes(ch) && Math.random() < 0.5) {
      await sleep(120 + Math.random() * 230);
    } else if (r < 0.25) {
      await sleep(Math.random() * 30);
    }
  }
}

export async function dropFiles(
  page: any,
  files: Array<{ name: string; buffer: Buffer; mime: string }>,
  opts: { input_selector?: string } = {},
): Promise<void> {
  const payload = files.map((f) => ({
    name: f.name,
    mime: f.mime,
    b64: f.buffer.toString("base64"),
  }));
  const r = await page.evaluate(
    async ([items, inputSel]: [any[], string]) => {
      const ce =
        (inputSel && document.querySelector(inputSel)) ||
        document.querySelector('[contenteditable="true"], textarea');
      if (!ce) return "no-input";
      const box =
        ce.closest("form") ||
        document.getElementById("composer") ||
        ce.closest('div[class*="rounded"]') ||
        ce.parentElement?.parentElement?.parentElement;
      if (!box) return "no-dropzone";
      const dt = new DataTransfer();
      for (const it of items) {
        const bin = atob(it.b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        dt.items.add(new File([bytes], it.name, { type: it.mime }));
      }
      const evOpts = { bubbles: true, cancelable: true, dataTransfer: dt };
      box.dispatchEvent(new DragEvent("dragenter", evOpts));
      box.dispatchEvent(new DragEvent("dragover", evOpts));
      box.dispatchEvent(new DragEvent("drop", evOpts));
      return "dropped:" + items.map((i) => i.name).join(",");
    },
    [payload, opts.input_selector || ""],
  );
  if (!String(r).startsWith("dropped:")) {
    throw new UploadError(`拖拽未落地: ${JSON.stringify(r)}（无输入容器/无落点）`);
  }
}
