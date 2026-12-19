/** SDK 契约探针：五家已安装官方 SDK 的导出/句柄契约（移植自 agentlink driver-contracts.js 思路）。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DRIVER_CONTRACTS,
  probeDriverHandle,
  probeDriverSdk,
} from "../src/drivers/index.ts";

const PKGS: Record<string, string> = {
  pi: "@earendil-works/pi-coding-agent",
  claude: "@anthropic-ai/claude-agent-sdk",
  codex: "@openai/codex-sdk",
  dsh: "@deepseek-ai/dsh-sdk-client",
  opencode: "@opencode/sdk",
};

test("五家 SDK 包可导入且导出契约满足", async () => {
  for (const [name, pkg] of Object.entries(PKGS)) {
    const mod = await import(pkg);
    const res = probeDriverSdk(name, mod);
    assert.equal(res.ok, true, `${name}: ${res.missing.join("; ")}`);
    assert.equal(res.pkg, DRIVER_CONTRACTS[name].pkg);
  }
});

test("句柄契约检查各状态", () => {
  assert.equal(probeDriverHandle("pi", { prompt() {}, dispose() {} }).ok, true);
  assert.equal(probeDriverHandle("pi", { prompt() {} }).ok, false);
  assert.equal(probeDriverHandle("codex", { thread: { run() {} } }).ok, true);
  assert.equal(probeDriverHandle("codex", { thread: {} }).ok, false);
  assert.equal(probeDriverHandle("dsh", { harness: { run() {}, close() {} } }).ok, true);
  assert.equal(probeDriverHandle("opencode", { host: { close() {} } }).ok, true);
  assert.equal(probeDriverHandle("opencode", { host: {} }).ok, false);
  assert.equal(probeDriverHandle("unknown", {}).ok, false);
  assert.equal(probeDriverSdk("unknown", {}).ok, false);
});

test("未知驱动 getDriver 明确报错", async () => {
  const { getDriver } = await import("../src/drivers/index.ts");
  await assert.rejects(() => getDriver("nope"), /未知驱动/);
});
