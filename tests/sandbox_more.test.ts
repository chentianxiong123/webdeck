import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { TestSandbox, withSandbox } from "./helpers/sandbox.ts";

test("agent 在沙箱 cwd 写文件：副作用只在沙箱", async () => {
  await withSandbox({}, async (sb) => {
    const r = await sb.exec(process.execPath, ["-e", "require('fs').writeFileSync('out.txt','written')"]);
    assert.equal(r.exitCode, 0);
    assert.equal(await sb.readWork("out.txt"), "written");
    assert.deepEqual(await sb.listWork(), ["out.txt"]);
  });
});

test("exec 捕获 stdout/stderr/exitCode", async () => {
  await withSandbox({}, async (sb) => {
    const r = await sb.exec(process.execPath, ["-e", "console.log('o'); console.error('e'); process.exit(3)"]);
    assert.equal(r.stdout.trim(), "o");
    assert.equal(r.stderr.trim(), "e");
    assert.equal(r.exitCode, 3);
  });
});

test("preSeed 拒绝路径逃逸（绝对路径/..）", async () => {
  await assert.rejects(() => TestSandbox.create({ preSeed: { "/etc/x": "x" } }), /逃逸/);
  await assert.rejects(() => TestSandbox.create({ preSeed: { "../x": "x" } }), /逃逸/);
});

test("withSandbox 保留并恢复外部已有 env", async () => {
  const prev = process.env.WEBDECK_PI_HOME;
  process.env.WEBDECK_PI_HOME = "/tmp/preexisting-webdeck-pi";
  try {
    let inside = "";
    await withSandbox({}, async (sb) => {
      inside = process.env.WEBDECK_PI_HOME || "";
      assert.equal(inside, sb.piHome);
      assert.notEqual(inside, "/tmp/preexisting-webdeck-pi");
    });
    assert.equal(process.env.WEBDECK_PI_HOME, "/tmp/preexisting-webdeck-pi");
  } finally {
    if (prev === undefined) delete process.env.WEBDECK_PI_HOME;
    else process.env.WEBDECK_PI_HOME = prev;
  }
});

test("dispose 后沙箱目录确实被删", async () => {
  const sb = await TestSandbox.create({ seedPi: true });
  const root = sb.root;
  const res = await sb.dispose();
  assert.equal(res.dirRemoved, true);
  assert.equal(fs.existsSync(root), false);
});
