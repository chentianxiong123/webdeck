import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { errorCode, errorJson } from "../src/errors.ts";
import {
  BrowserError, CaptchaError, ConfigError, DriverError, LoginExpiredError,
  ProtocolError, SelectorError, SessionLostError, SubagentError, UploadError, VerificationError,
} from "../src/errors.ts";
import { StateStore, blockKey } from "../src/state.ts";
import { settle, waitUntil } from "../src/waiting.ts";
import { mkTmp } from "./helpers.ts";

test("错误码映射全覆盖", () => {
  const cases: Array<[unknown, string]> = [
    [new LoginExpiredError(), "NOT_LOGGED_IN"],
    [new SessionLostError(), "SESSION_LOST"],
    [new CaptchaError(), "CAPTCHA"],
    [new SelectorError(), "SELECTOR_MISS"],
    [new UploadError(), "UPLOAD_FAILED"],
    [new ProtocolError(), "PROTOCOL_ERROR"],
    [new BrowserError(), "BROWSER_ERROR"],
    [new SubagentError(), "SUBAGENT_ERROR"],
    [new VerificationError(), "VERIFICATION_FAILED"],
    [new ConfigError(), "CONFIG_ERROR"],
    [new DriverError(), "DRIVER_ERROR"],
    [new Error("x"), "INTERNAL_ERROR"],
  ];
  for (const [err, code] of cases) assert.equal(errorCode(err), code);
  assert.deepEqual(JSON.parse(errorJson("X", "msg")), { error: "X", message: "msg" });
});

test("StateStore 注入时钟/多次审计/blockKey 差异", () => {
  const dir = mkTmp();
  const store = new StateStore(dir, { now: () => 123 });
  assert.equal(store.tryClaim("k1", { a: 1 }), true);
  store.audit("e1", { x: 1 });
  store.audit("e2", { x: 2 });
  const claims = JSON.parse(fs.readFileSync(path.join(dir, "claims.json"), "utf8"));
  assert.equal(claims.k1.ts, 123);
  assert.equal(claims.k1.a, 1);
  const lines = fs.readFileSync(path.join(dir, "audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].event, "e1");
  assert.equal(lines[0].ts, 123);
  assert.notEqual(blockKey("a", "x"), blockKey("b", "x"));
  assert.notEqual(blockKey("a", "x"), blockKey("a", "y"));
  assert.equal(blockKey("a", "x"), blockKey("a", "x"));
});

test("waitUntil 谓词抛错示例为未就绪；settle 走 page.waitForTimeout", async () => {
  let n = 0;
  await waitUntil(async () => {
    n += 1;
    if (n < 3) throw new Error("transient DOM");
    return true;
  }, { timeout: 1, pollDelay: 0.001 });
  assert.equal(n, 3);
  const calls: number[] = [];
  await settle({ waitForTimeout: async (ms: number) => { calls.push(ms); } }, 123);
  assert.deepEqual(calls, [123]);
});
