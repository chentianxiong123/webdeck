/** 驱动沙箱测试（移植自 agentlink archive/old/test/driver-sandbox.test.js）：预置假会话文件验证纯读路径。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { withSandbox } from "./helpers/sandbox.ts";
import piDriver from "../src/drivers/pi.ts";
import claudeDriver from "../src/drivers/claude.ts";
import codexDriver from "../src/drivers/codex.ts";

test("Pi driver: describeModel 读 model_change + history 纯读", async () => {
  await withSandbox({ seedPi: true, piModel: "pi-inherited-model", piProvider: "pi-prov" }, async (sb) => {
    const session = {
      messages: [],
      sessionFile: `${sb.piSessionsRoot}/--tmp--/seed-pi-session-0001.jsonl`,
      __modelSource: "inherited",
    };
    const m = await piDriver.describeModel(session);
    assert.equal(m?.id, "pi-inherited-model");
    assert.equal(m?.provider, "pi-prov");
  });
});

test("Claude driver: describeModel/history 读 transcript", async () => {
  await withSandbox({ seedClaude: true, claudeModel: "claude-inherited-model" }, async (sb) => {
    const session = { sessionId: "seed-claude-session-0001", __modelSource: "inherited" };
    const m = await claudeDriver.describeModel(session);
    assert.equal(m?.id, "claude-inherited-model");
    const h = await claudeDriver.history(session, 10);
    assert.ok(Array.isArray(h));
  });
});

test("Codex driver: describeModel/history 读 rollout", async () => {
  await withSandbox({ seedCodex: true, codexModel: "codex-inherited-model" }, async () => {
    const thread = { id: "seed-codex-thread-0001", __modelSource: "inherited" };
    const m = await codexDriver.describeModel(thread);
    assert.equal(m?.id, "codex-inherited-model");
    const h = await codexDriver.history({ id: "seed-codex-thread-0001" }, 10);
    assert.ok(Array.isArray(h));
  });
});

test("未知 session 不崩", async () => {
  await withSandbox({}, async () => {
    assert.deepEqual(await claudeDriver.history({ sessionId: "does-not-exist" }, 5), []);
    assert.deepEqual(await codexDriver.history({ id: "does-not-exist" }, 5), []);
  });
});
