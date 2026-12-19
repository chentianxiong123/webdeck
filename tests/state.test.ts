import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { StateStore, blockKey } from "../src/state.ts";
import { mkTmp } from "./helpers.ts";

test("state tryClaim dedupe and audit", () => {
  const dir = mkTmp();
  const store = new StateStore(dir);
  const key = blockKey("assistant:1", '{"id":"r1"}');
  assert.equal(store.tryClaim(key, { round_id: "r1" }), true);
  assert.equal(store.tryClaim(key, { round_id: "r1" }), false);
  assert.equal(store.claimed(key), true);
  store.audit("job_done", { key });
  const audit = fs.readFileSync(path.join(dir, "audit.jsonl"), "utf8");
  assert.ok(audit.includes('"event":"job_done"'));
  // 重新加载仍认领
  const store2 = new StateStore(dir);
  assert.equal(store2.tryClaim(key), false);
});
