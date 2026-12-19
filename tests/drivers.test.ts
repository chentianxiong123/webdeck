import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DRIVER_CONTRACTS,
  driverNames,
  extractLastAssistantText,
  getDriver,
  normalizeModel,
  probeDriverHandle,
  probeDriverSdk,
  sameModel,
} from "../src/drivers/index.ts";
import { renderPiProvider } from "../src/drivers/pi.ts";
import { renderClaudeProviderEnv } from "../src/drivers/claude.ts";
import { renderCodexProvider } from "../src/drivers/codex.ts";
import { extractText, renderOpenCodeProvider } from "../src/drivers/opencode.ts";

test("normalize and same model", () => {
  const m = normalizeModel({ provider: "deepseek", model: "deepseek-v4", source: "pin" })!;
  assert.deepEqual(m, { provider: "deepseek", id: "deepseek-v4", source: "pin" });
  assert.equal(normalizeModel({}), null);
  assert.equal(sameModel(m, { provider: "deepseek", id: "deepseek-v4", source: "default" }), true);
  assert.equal(sameModel(m, { provider: "other", id: "deepseek-v4", source: "pin" }), false);
  assert.equal(sameModel({ provider: "", id: "x", source: "default" }, { provider: "", id: "x", source: "pin" }), true);
});

test("extract last assistant text", () => {
  const msgs = [
    { role: "user", content: "hi" },
    { role: "assistant", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] },
    { role: "assistant", content: "last" },
  ];
  assert.equal(extractLastAssistantText(msgs), "last");
  assert.equal(extractLastAssistantText([{ role: "assistant", content: "only" }]), "only");
  assert.equal(extractLastAssistantText("raw"), "raw");
});

test("driver registry and contracts", async () => {
  assert.deepEqual([...driverNames()].sort(), ["claude", "codex", "dsh", "opencode", "pi"]);
  for (const name of driverNames()) {
    const driver = await getDriver(name);
    assert.equal(driver.name, name);
    assert.equal(typeof driver.create, "function");
    assert.equal(typeof driver.drive, "function");
    assert.equal(typeof driver.dispose, "function");
    assert.ok(DRIVER_CONTRACTS[name].pkg);
  }
  assert.deepEqual(probeDriverSdk("dsh", { DeepSeekHarness: class {} }).missing, []);
  assert.ok(probeDriverSdk("dsh", {}).missing.length > 0);
  assert.equal(probeDriverHandle("dsh", { harness: { run() {}, close() {} } }).ok, true);
  assert.equal(probeDriverHandle("dsh", { harness: { run() {} } }).ok, false);
});

test("provider render helpers", () => {
  assert.deepEqual(renderPiProvider({ baseUrl: "http://x", model: "m" }), {
    baseUrl: "http://x", models: [{ id: "m", name: "m" }],
  });
  assert.deepEqual(renderClaudeProviderEnv({ baseUrl: "http://x", apiKey: "k" }), {
    ANTHROPIC_BASE_URL: "http://x", ANTHROPIC_AUTH_TOKEN: "k",
  });
  const codex = renderCodexProvider({ provider: "p", baseUrl: "http://x", apiKey: "k" });
  assert.ok(codex.some((l: string) => l.includes("wire_api = \"responses\"")));
  const oc = renderOpenCodeProvider({ provider: "p", baseUrl: "http://x", apiKey: "k", model: "m" });
  assert.equal(oc.model, "p/m");
  assert.equal(oc.provider["p"].npm, "@ai-sdk/openai-compatible");
  assert.equal(extractText({ content: [{ type: "text", text: "hi" }, { type: "image" }] }), "hi");
});
