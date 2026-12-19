import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { VerificationError } from "../src/errors.ts";
import { extractDiffPaths, parseLoc, safePath, verifyCollectResult, verifyRewriteResult } from "../src/verifier.ts";
import { mkTmp } from "./helpers.ts";

test("parseLoc 各种形式", () => {
  assert.deepEqual(parseLoc("a.txt:12"), ["a.txt", 12]);
  assert.deepEqual(parseLoc("a.txt"), ["a.txt", null]);
  assert.deepEqual(parseLoc("dir/a:b.txt:3"), ["dir/a:b.txt", 3]);
  assert.deepEqual(parseLoc("dir/a:b.txt"), ["dir/a:b.txt", null]);
});

test("safePath 拒绝符号链接逃逸", () => {
  const dir = mkTmp();
  const outside = mkTmp("outside-");
  fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "link.txt"));
  assert.throws(() => safePath(dir, "link.txt"), VerificationError);
  assert.equal(safePath(dir, "ok.txt"), path.join(fs.realpathSync(dir), "ok.txt"));
});

test("collect 非 found 原样返回；非法 found 报错", () => {
  const dir = mkTmp();
  const nf = { task_id: "t1", status: "not_found" as const, found: false, quotes: [], uncertain: false };
  assert.equal(verifyCollectResult(nf, dir), nf);
  assert.throws(
    () => verifyCollectResult({ task_id: "t1", status: "found", found: false, quotes: [], uncertain: false }, dir),
    VerificationError,
  );
  assert.throws(
    () => verifyCollectResult({ task_id: "t1", status: "found", found: true, quotes: [], uncertain: false }, dir),
    VerificationError,
  );
  assert.throws(
    () => verifyCollectResult({ task_id: "t1", status: "found", found: true, quotes: [{ loc: "a.txt:1", text: "" }], uncertain: false }, dir),
    VerificationError,
  );
});

test("rewrite 非 ok/未应用原样返回；空 diff/无头/路径逃逸报错", () => {
  const dir = mkTmp();
  const uncertain = { task_id: "t2", status: "uncertain" as const, applied: false, diff: "", unchanged_reason: "ambiguous" };
  assert.equal(verifyRewriteResult(uncertain, dir), uncertain);
  assert.throws(
    () => verifyRewriteResult({ task_id: "t2", status: "ok", applied: true, diff: "", unchanged_reason: "" }, dir),
    VerificationError,
  );
  assert.throws(
    () => verifyRewriteResult({ task_id: "t2", status: "ok", applied: true, diff: "@@ -1 +1 @@\n-a\n+b\n", unchanged_reason: "" }, dir),
    VerificationError,
  );
  assert.throws(
    () => verifyRewriteResult({ task_id: "t2", status: "ok", applied: true, diff: "--- a/../x\n+++ b/../x\n@@ -1 +1 @@\n-a\n+b\n", unchanged_reason: "" }, dir),
    VerificationError,
  );
});

test("extractDiffPaths 去重/devnull/引号剥离", () => {
  const diff = [
    "--- a/a.txt",
    "+++ b/a.txt",
    "--- /dev/null",
    "+++ b/new file.txt",
    "--- \"a/old.txt\"",
    "+++ \"b/old.txt\"",
  ].join("\n");
  assert.deepEqual(extractDiffPaths(diff), ["a.txt", "new file.txt", "old.txt"]);
});
