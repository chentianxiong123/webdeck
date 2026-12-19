/** 运行时隔离工具（移植自 agentlink archive/old/test/isolation.test.js 核心断言）。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  claudeSandbox,
  codexSandbox,
  copyIfExists,
  dshSandbox,
  envList,
  linkDirIfExists,
  opencodeSandbox,
  piSandbox,
  readJson,
  sandboxRoot,
  vendorDir,
} from "../src/drivers/isolation.ts";
import { mkTmp } from "./helpers.ts";

test("sandboxRoot / vendorDir", () => {
  const tmp = mkTmp();
  assert.equal(sandboxRoot(tmp, {}), path.join(path.resolve(tmp), "sandbox"));
  assert.equal(sandboxRoot(tmp, { WEBDECK_SANDBOX: path.join(tmp, "custom") }), path.join(tmp, "custom"));
  const dir = vendorDir(tmp, "pi");
  assert.equal(dir, path.join(tmp, "pi"));
  assert.ok(fs.existsSync(dir));
});

test("copyIfExists / linkDirIfExists / readJson / envList", () => {
  const tmp = mkTmp();
  const src = path.join(tmp, "src.txt");
  fs.writeFileSync(src, "secret", { mode: 0o600 });
  const dest = path.join(tmp, "sub", "dest.txt");
  assert.equal(copyIfExists(src, dest), true);
  assert.equal(fs.readFileSync(dest, "utf8"), "secret");
  assert.equal(copyIfExists(path.join(tmp, "missing"), dest), false);

  const srcDir = path.join(tmp, "real");
  fs.mkdirSync(srcDir);
  const link = path.join(tmp, "link");
  assert.equal(linkDirIfExists(srcDir, link), true);
  assert.ok(fs.existsSync(link));
  assert.equal(linkDirIfExists(path.join(tmp, "missing"), path.join(tmp, "link2")), false);

  const json = path.join(tmp, "a.json");
  fs.writeFileSync(json, JSON.stringify({ a: 1 }));
  assert.deepEqual(readJson(json, {}), { a: 1 });
  assert.deepEqual(readJson(path.join(tmp, "bad.json"), { fallback: true }), { fallback: true });
  assert.deepEqual(envList("a, b ,,c"), ["a", "b", "c"]);
  assert.equal(envList(""), null);
  assert.equal(envList(undefined), null);
});

test("各厂商沙箱目录布局（不继承用户凭据/会话）", () => {
  const tmp = mkTmp();
  const opts = { inheritCredentials: false, inheritSessions: false };
  const c = claudeSandbox(tmp, opts);
  assert.equal(c, path.join(tmp, "claude"));
  assert.ok(fs.existsSync(c));
  const x = codexSandbox(tmp, opts);
  assert.equal(x, path.join(tmp, "codex"));
  const p = piSandbox(tmp, opts);
  assert.equal(p, path.join(tmp, "pi"));
  const o = opencodeSandbox(tmp, opts);
  assert.equal(o, path.join(tmp, "opencode"));
  const d = dshSandbox(tmp, opts);
  assert.equal(d.dir, path.join(tmp, "dsh"));
  assert.ok(fs.existsSync(d.home));
});
