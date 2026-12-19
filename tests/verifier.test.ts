import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { VerificationError } from "../src/errors.ts";
import { verifyCollectResult, verifyRewriteResult } from "../src/verifier.ts";
import { mkTmp } from "./helpers.ts";

test("collect quote verified and line recomputed", () => {
  const dir = mkTmp();
  fs.writeFileSync(path.join(dir, "a.txt"), "hello\nworld\n");
  const verified = verifyCollectResult(
    { task_id: "t1", status: "found", found: true, quotes: [{ loc: "a.txt:1", text: "world" }], uncertain: false },
    dir,
  );
  assert.equal(verified.quotes[0].loc, "a.txt:2");
});

test("collect quote must exist verbatim", () => {
  const dir = mkTmp();
  fs.writeFileSync(path.join(dir, "a.txt"), "hello world\n");
  assert.throws(
    () => verifyCollectResult(
      { task_id: "t1", status: "found", found: true, quotes: [{ loc: "a.txt:1", text: "hello  world" }], uncertain: false },
      dir,
    ),
    VerificationError,
  );
});

test("collect path escape rejected", () => {
  const dir = mkTmp();
  const outside = path.join(path.dirname(dir), "outside.txt");
  fs.writeFileSync(outside, "secret");
  assert.throws(
    () => verifyCollectResult(
      { task_id: "t1", status: "found", found: true, quotes: [{ loc: "../outside.txt:1", text: "secret" }], uncertain: false },
      dir,
    ),
    VerificationError,
  );
});

test("rewrite diff apply check", () => {
  const dir = mkTmp();
  fs.writeFileSync(path.join(dir, "a.txt"), "hi\n");
  const diff = "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-hi\n+bye\n";
  const result = { task_id: "t2", status: "ok" as const, applied: true, diff, unchanged_reason: "" };
  assert.equal(verifyRewriteResult(result, dir), result);
});

test("rewrite bad diff rejected", () => {
  const dir = mkTmp();
  fs.writeFileSync(path.join(dir, "a.txt"), "hi\n");
  const diff = "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-nope\n+bye\n";
  assert.throws(
    () => verifyRewriteResult({ task_id: "t2", status: "ok", applied: true, diff, unchanged_reason: "" }, dir),
    VerificationError,
  );
});
