import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { StateStore, blockKey } from "../src/state.ts";
import { RateLimitError, errorCode, errorJson } from "../src/errors.ts";
import { mkTmp } from "./helpers.ts";

test("conversation 绑定持久化、空值保留旧绑定、calls 累加", () => {
  const dir = mkTmp();
  const s = new StateStore(dir);
  assert.equal(s.getConversation(), null);
  assert.equal(s.getConversation()?.cid, undefined);
  let c = s.bindConversation("cid-1", "http://x/1", "标题");
  assert.equal(c.cid, "cid-1");
  assert.equal(c.title, "标题");
  c = s.touchConversation();
  assert.equal(c.calls, 1);
  // 空参数不覆盖已有绑定（对齐 AIweb2mcp binding keeps session）
  c = s.bindConversation("", "", "");
  assert.equal(c.cid, "cid-1");
  assert.equal(c.url, "http://x/1");
  assert.equal(c.calls, 1);
  // 新实例重载
  const s2 = new StateStore(dir);
  const loaded = s2.getConversation()!;
  assert.equal(loaded.cid, "cid-1");
  assert.equal(loaded.url, "http://x/1");
  assert.equal(loaded.calls, 1);
});

test("损坏的 claims / conversation / daily 文件不崩，按空状态启动", () => {
  const dir = mkTmp();
  fs.writeFileSync(path.join(dir, "claims.json"), "{corrupt");
  fs.writeFileSync(path.join(dir, "conversation.json"), "[1,2,3]");
  fs.writeFileSync(path.join(dir, "daily.json"), "nope");
  const s = new StateStore(dir);
  assert.equal(s.claimed("x"), false);
  assert.equal(s.tryClaim("x"), true);
  assert.equal(s.getConversation(), null);
  assert.equal(s.getDailyRounds(), 0);
  assert.equal(s.addDailyRound(), 1);
});

test("StateStore 重新加载仍保留 claims / 审计追加", () => {
  const dir = mkTmp();
  const key = blockKey("turn", '{"task":"a"}');
  assert.notEqual(key, blockKey("turn", '{"task":"b"}'));
  const s = new StateStore(dir);
  assert.equal(s.tryClaim(key, { turn_key: "t" }), true);
  s.audit("one", { a: 1 });
  s.audit("two", { b: 2 });
  const s2 = new StateStore(dir);
  assert.equal(s2.tryClaim(key), false);
  const lines = fs.readFileSync(path.join(dir, "audit.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
});

test("错误契约：RateLimitError 映射 + errorJson 形状", () => {
  assert.equal(errorCode(new RateLimitError("超限")), "RATE_LIMIT");
  assert.equal(errorJson("RATE_LIMIT", "超限"), '{"error":"RATE_LIMIT","message":"超限"}');
});
