import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../src/config.ts";
import { CaptchaError, LoginExpiredError, errorCode } from "../src/errors.ts";
import { ReentrantLock } from "../src/input.ts";
import { extractAnswer, normalize } from "../src/observer.ts";
import { waitUntil } from "../src/waiting.ts";
import { mkTmp } from "./helpers.ts";

test("load platform profile fields", () => {
  const dir = mkTmp();
  fs.writeFileSync(path.join(dir, "platforms_data.json"), JSON.stringify({
    deepseek: {
      input_selector: "textarea",
      answer_selector: '[class*="answer"]',
      generating_selector: "",
      answer_max_len: 4000,
      exclude_selectors: ['[class*="suggest"]'],
    },
  }));
  fs.writeFileSync(path.join(dir, "config.toml"),
    '[browser]\nplatforms_data_path = "platforms_data.json"\nplatform_key = "deepseek"\ninput_selector = "textarea, div"\n');
  const cfg = loadConfig(path.join(dir, "config.toml"));
  assert.equal(cfg.browser.assistant_selector, '[class*="answer"]');
  assert.deepEqual(cfg.browser.exclude_selectors, ['[class*="suggest"]']);
  assert.equal(cfg.browser.input_selector, "textarea, div");
});

test("error code contract", () => {
  assert.equal(errorCode(new LoginExpiredError("x")), "NOT_LOGGED_IN");
  assert.equal(errorCode(new CaptchaError("x")), "CAPTCHA");
  assert.equal(errorCode(new Error("x")), "INTERNAL_ERROR");
});

test("observer normalize and extract", () => {
  assert.equal(normalize("hello\n\tworld ( )"), "hello world");
  assert.equal(extractAnswer("问题内容 这是回答内容", "问题内容", 100), "这是回答内容");
});

test("wait until event driven", async () => {
  let n = 0;
  await waitUntil(async () => ++n >= 3, { timeout: 1, stage: "test", pollDelay: 0.001 });
  await assert.rejects(
    () => waitUntil(async () => false, { timeout: 0.01, stage: "timeout-test", pollDelay: 0.001 }),
    /等待超时/,
  );
});

test("reentrant lock nested", async () => {
  const lock = new ReentrantLock();
  await lock.run(async () => {
    await lock.run(async () => undefined);
  });
});
