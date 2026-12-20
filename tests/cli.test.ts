import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { mkTmp } from "./helpers.ts";
import { renderAgentJobBlock } from "../src/protocol.ts";

const CLI = path.resolve(import.meta.dirname, "..", "src", "cli.ts");

function run(args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
}

test("cli --version / --help", () => {
  const v = run(["--version"]);
  assert.equal(v.status, 0);
  assert.match(v.stdout.trim(), /^0\.2\.0$/);
  const h = run(["--help"]);
  assert.equal(h.status, 0);
  for (const driver of ["pi", "claude", "codex", "opencode", "dsh"]) assert.ok(h.stdout.includes(driver));
});

test("cli parse 成功与失败", () => {
  const dir = mkTmp();
  const good = path.join(dir, "good.txt");
  fs.writeFileSync(good, renderAgentJobBlock({ id: "r1", jobs: [{ id: "t1", type: "collect" }] } as any));
  const ok = run(["parse", good]);
  assert.equal(ok.status, 0);
  assert.ok(ok.stdout.includes("begin subagent call r1"));
  assert.ok(ok.stdout.includes("id = \"r1\""));
  assert.ok(!ok.stdout.trim().startsWith("{"));
  const bad = path.join(dir, "bad.txt");
  fs.writeFileSync(bad, "no block");
  const fail = run(["parse", bad]);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /未找到/);
  assert.equal(run(["parse"]).status, 1);
});

test("cli doctor 输出配置与待补项", () => {
  const dir = mkTmp();
  const cfg = path.join(dir, "config.toml");
  fs.writeFileSync(cfg, 'workspace = "."\n[browser]\nassistant_selector = "ans"\ninput_selector = "inp"\nsend_selector = "send"\n[model]\nmodel = "m"\n');
  const r = run(["doctor", "--config", cfg]);
  assert.equal(r.status, 0);
  assert.ok(r.stdout.includes("fence_job = agentjob"));
  assert.ok(r.stdout.includes("browser.assistant_selector = ans"));
  assert.ok(!r.stdout.trim().startsWith("{"));
  assert.ok(!r.stderr.includes("配置待补"));
});

test("cli 未知命令返回 1", () => {
  const r = run(["nope"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /未知命令/);
});
