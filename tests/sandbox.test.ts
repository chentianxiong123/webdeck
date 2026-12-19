import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { TestSandbox, withSandbox } from "./helpers/sandbox.ts";

test("sandbox 预置文件与种子会话都在沙箱内", async () => {
  const sb = await TestSandbox.create({
    seedPi: true,
    seedClaude: true,
    seedCodex: true,
    piModel: "pi-m",
    preSeed: { "task.txt": "do it" },
  });
  const root = sb.root;
  try {
    assert.ok(root.includes("webdeck-sbx-"));
    assert.ok(sb.piSessionsRoot.startsWith(root));
    assert.ok(sb.claudeProjectsRoot.startsWith(root));
    assert.ok(sb.codexSessionsRoot.startsWith(root));
    assert.ok(fs.existsSync(path.join(sb.piSessionsRoot, "--tmp--", "seed-pi-session-0001.jsonl")));
    assert.ok(fs.existsSync(path.join(sb.claudeProjectsRoot, "-tmp", "seed-claude-session-0001.jsonl")));
    assert.ok(fs.existsSync(path.join(sb.codexSessionsRoot, "rollout-seed-codex-thread-0001.jsonl")));
    assert.equal(await sb.readWork("task.txt"), "do it");
    assert.equal(process.env.WEBDECK_PI_HOME, sb.piHome);
    assert.equal(process.env.WEBDECK_CLAUDE_HOME, sb.claudeHome);
    assert.equal(process.env.WEBDECK_CODEX_HOME, sb.codexHome);
  } finally {
    await sb.dispose();
  }
  assert.equal(fs.existsSync(root), false, "dispose 后目录应被删");
  assert.equal(process.env.WEBDECK_PI_HOME, undefined, "环境变量应恢复");
});

test("sandbox resolveInWork 拒绝逃逸", async () => {
  await withSandbox({}, async (sb) => {
    assert.throws(() => sb.resolveInWork("../x"), /逃逸/);
    assert.throws(() => sb.resolveInWork("/etc/passwd"), /逃逸/);
    assert.equal(sb.resolveInWork("a/b.txt"), path.join(sb.cwd, "a/b.txt"));
  });
});

test("sandbox exec 在工作区运行并可超时强杀", async () => {
  await withSandbox({}, async (sb) => {
    const r = await sb.exec(process.execPath, ["-e", "console.log('hi'); process.exit(0)"]);
    assert.equal(r.exitCode, 0);
    assert.equal(r.stdout.trim(), "hi");
    await assert.rejects(() => sb.exec(process.execPath, ["-e", "setTimeout(()=>{}, 5000)"], { timeoutMs: 50 }), /超时/);
    assert.ok(sb.killActions >= 1);
  });
});

test("sandbox dispose 幂等；withSandbox 抛错也清理", async () => {
  const sb = await TestSandbox.create();
  const root = sb.root;
  await sb.dispose();
  await sb.dispose();
  assert.equal(fs.existsSync(root), false);

  let capturedRoot = "";
  await assert.rejects(
    () => withSandbox({}, async (inner) => {
      capturedRoot = inner.root;
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(fs.existsSync(capturedRoot), false);
});
