import { test } from "node:test";
import assert from "node:assert/strict";
import { CaptchaError, SelectorError, UploadError } from "../src/errors.ts";
import { ReentrantLock, dropFiles, humanClick, humanType } from "../src/input.ts";
import { answerText, extractAnswer, isSelectorVisible, messagesText, normalize, waitAnswer } from "../src/observer.ts";
import { defaultConfig } from "../src/config.ts";

test("ReentrantLock 跨任务互斥、同任务可重入", async () => {
  const lock = new ReentrantLock();
  const events: string[] = [];
  const task = async (name: string) => {
    await lock.run(async () => {
      events.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, 10));
      events.push(`${name}:end`);
    });
  };
  await Promise.all([task("a"), task("b")]);
  assert.deepEqual(events, ["a:start", "a:end", "b:start", "b:end"]);
  await lock.run(async () => {
    await lock.run(async () => undefined);
  });
});

test("humanType 逐字派发", async () => {
  const chars: string[] = [];
  const delays: number[] = [];
  const box = { pressSequentially: async (ch: string, opts: any) => { chars.push(ch); delays.push(opts.delay); } };
  await humanType(box, "ab", { delay_min_ms: 5, delay_max_ms: 5 });
  assert.equal(chars.join(""), "ab");
  assert.ok(delays.every((d) => d >= 5 && d <= 5));
});

test("humanClick 无 bbox 走普通点击；有 bbox 走 CDP 轨迹；失败走同坐标兜底", async () => {
  const events: string[] = [];
  const page = (cdpSend: any, bring: any = async () => events.push("front")) => ({
    bringToFront: bring,
    context: () => ({ newCDPSession: async () => ({ send: cdpSend }) }),
  });
  // 无 bbox
  let clicks = 0;
  const box1 = { boundingBox: async () => null, click: async () => { clicks += 1; } };
  await humanClick(page(async () => undefined), box1);
  assert.equal(clicks, 1);

  // 有 bbox：CDP 轨迹
  const sent: any[] = [];
  const cdpPage = page(async (method: string, params: any) => { sent.push({ method, params }); });
  const box2 = { boundingBox: async () => ({ x: 0, y: 0, width: 100, height: 100 }), click: async () => { events.push("click"); } };
  await humanClick(cdpPage, box2);
  const moves = sent.filter((s) => s.method === "Input.dispatchMouseEvent" && s.params.type === "mouseMoved");
  assert.ok(moves.length >= 12);
  assert.ok(events.includes("click"));

  // 点击失败 → 同坐标 pressed/released
  const sent2: any[] = [];
  const cdpPage2 = page(async (method: string, params: any) => { sent2.push({ method, params }); });
  const box3 = {
    boundingBox: async () => ({ x: 0, y: 0, width: 100, height: 100 }),
    click: async () => { throw new Error("actionability timeout"); },
    scrollIntoViewIfNeeded: async () => undefined,
  };
  await humanClick(cdpPage2, box3);
  const types = sent2.map((s) => s.params?.type).filter(Boolean);
  assert.ok(types.includes("mousePressed"));
  assert.ok(types.includes("mouseReleased"));
});

test("dropFiles 成功传 base64；失败抛 UploadError", async () => {
  let captured: any = null;
  const fakePage = (result: string) => ({
    evaluate: async (_fn: any, arg: any) => { captured = arg; return result; },
  });
  await dropFiles(fakePage("dropped:a.txt"), [{ name: "a.txt", buffer: Buffer.from("hi"), mime: "text/plain" }]);
  assert.equal(captured[0][0].b64, Buffer.from("hi").toString("base64"));
  await assert.rejects(
    () => dropFiles(fakePage("no-input"), [{ name: "a.txt", buffer: Buffer.from("hi"), mime: "text/plain" }]),
    UploadError,
  );
});

test("isSelectorVisible 任一可见即真；异常/空选择器为假", async () => {
  assert.equal(await isSelectorVisible({}, ""), false);
  const fake = { locator: () => ({ count: async () => 2, nth: (i: number) => ({ isVisible: async () => i === 1 }) }) };
  assert.equal(await isSelectorVisible(fake, ".x"), true);
  const hidden = { locator: () => ({ count: async () => 1, nth: () => ({ isVisible: async () => false }) }) };
  assert.equal(await isSelectorVisible(hidden, ".x"), false);
  const broken = { locator: () => { throw new Error("boom"); } };
  assert.equal(await isSelectorVisible(broken, ".x"), false);
});

test("messagesText / answerText 读取与错误", async () => {
  const cfg = defaultConfig().browser;
  cfg.message_list_selector = "msgs";
  cfg.assistant_selector = "ans";
  const fake = {
    locator: (sel: string) => ({
      count: async () => 2,
      first: () => ({ waitFor: async () => undefined }),
      nth: (i: number) => ({
        evaluate: async () => (sel === "ans" ? (i === 0 ? "hidden" : " answer ") : (i === 0 ? "hello" : "world")),
        isVisible: async () => i === 1,
        innerText: async () => (i === 0 ? "hidden" : " answer "),
      }),
      last: () => ({ innerText: async () => "last" }),
    }),
  };
  assert.equal(await messagesText(fake, cfg), "hello\nworld");
  assert.equal(await answerText(fake, cfg), "answer");

  const empty = { locator: () => ({ count: async () => 0, first: () => ({ waitFor: async () => undefined }) }) };
  await assert.rejects(() => messagesText(empty, cfg), SelectorError);
  await assert.rejects(() => answerText(empty, cfg), SelectorError);
  cfg.assistant_selector = "";
  assert.equal(await answerText(empty, cfg), "");
});

test("waitAnswer 完成/验证码/超时分支", async () => {
  const cfg = defaultConfig().browser;
  cfg.message_list_selector = "msgs";
  cfg.assistant_selector = "ans";
  cfg.fallback_stable_rounds = 2;
  cfg.turn_timeout_s = 1;
  cfg.captcha_wait_s = 1;
  function makePage(states: string[]) {
    return {
      evaluate: async (fn: any) => {
        if (fn?.name === "observerInit") return undefined;
        if (fn?.name === "waitPromise") return states.shift() ?? "timeout";
        return undefined;
      },
      locator: () => ({
        count: async () => 1,
        first: () => ({ waitFor: async () => undefined }),
        nth: () => ({ evaluate: async () => "hello", innerText: async () => "hello", isVisible: async () => true }),
        last: () => ({ innerText: async () => "hello" }),
      }),
    };
  }
  assert.equal(await waitAnswer(makePage(["done"]), cfg, "prompt"), "hello");
  await assert.rejects(() => waitAnswer(makePage(["captcha"]), cfg, "prompt", { headless: true }), CaptchaError);
  assert.equal(await waitAnswer(makePage(["captcha", "done"]), cfg, "prompt"), "hello");
  await assert.rejects(() => waitAnswer(makePage(["captcha", "captcha"]), cfg, "prompt"), CaptchaError);
  await assert.rejects(() => waitAnswer(makePage(["timeout"]), cfg, "prompt"), /等待回答超时/);
  assert.equal(normalize(" a\n b ( ) "), "a b");
  assert.equal(extractAnswer("prompt answer", "prompt", 100), "answer");
});

test("ReentrantLock 回调抛错后释放锁，后续任务仍可执行", async () => {
  const lock = new ReentrantLock();
  await assert.rejects(() => lock.run(async () => { throw new Error("boom"); }), /boom/);
  let ran = false;
  await lock.run(async () => { ran = true; });
  assert.equal(ran, true);
});

test("withInputGuard 并发互斥（humanType 串行）", async () => {
  const events: string[] = [];
  const box = (name: string) => ({
    pressSequentially: async () => {
      events.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, 10));
      events.push(`${name}:end`);
    },
  });
  const { withInputGuard } = await import("../src/input.ts");
  await Promise.all([
    withInputGuard(() => humanType(box("a"), "x", { delay_min_ms: 5, delay_max_ms: 5 })),
    withInputGuard(() => humanType(box("b"), "y", { delay_min_ms: 5, delay_max_ms: 5 })),
  ]);
  assert.deepEqual(events, ["a:start", "a:end", "b:start", "b:end"]);
});
