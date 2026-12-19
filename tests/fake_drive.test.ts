/** 五家驱动 + 假多协议供应商（沙箱内、零真 token）——移植自 agentlink archive/old/test/fake-drive.test.js。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { withSandbox } from "./helpers/sandbox.ts";
import { startFakeProvider } from "./helpers/fake_provider.ts";
import { getDriver } from "../src/drivers/index.ts";

function withTimeout<T>(p: Promise<T>, label: string, ms = 30000): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} 超时 ${ms}ms`)), ms)),
  ]);
}

test("fake provider 三协议端点", async () => {
  const fake = await startFakeProvider();
  try {
    const post = async (url: string, body: any, headers: Record<string, string> = {}) => {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
      return { status: res.status, text: await res.text() };
    };
    const a = await post(`${fake.base}/v1/messages`, { model: "fake-model", max_tokens: 64, messages: [{ role: "user", content: "hi" }] }, { "x-api-key": "fake-key" });
    assert.equal(a.status, 200);
    assert.match(a.text, /FAKE-REPLY/);
    const o = await post(`${fake.base}/v1/chat/completions`, { model: "fake-model", messages: [{ role: "user", content: "hi" }] });
    assert.equal(o.status, 200);
    assert.match(o.text, /FAKE-REPLY/);
    const c = await post(`${fake.base}/v1/responses`, { model: "fake-model", input: "hi" });
    assert.equal(c.status, 200);
    assert.match(c.text, /FAKE-REPLY|response/);
  } finally {
    fake.kill();
  }
});

test("五家驱动在沙箱里打假供应商", async () => {
  const fake = await startFakeProvider();
  try {
    await withSandbox({ seedPi: true, seedClaude: true, seedCodex: true }, async (sb) => {
      // codex
      const codex = await getDriver("codex");
      const cs = await codex.create({
        cwd: sb.cwd,
        model: "fake-model",
        baseUrl: fake.base,
        apiKey: "fake-key",
        provider: "fake",
        env: { CODEX_HOME: sb.codexHome },
      });
      const creply = await withTimeout(codex.drive(cs, "1+1=?"), "codex drive");
      assert.ok(String(creply).includes("FAKE-REPLY"), `codex reply: ${String(creply).slice(0, 120)}`);
      await codex.dispose(cs);

      // dsh
      process.env.DSH_BIN_JS = "/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js";
      process.env.DSH_HOME = path.join(sb.root, "dsh-home");
      process.env.DEEPSEEK_BASE_URL = `${fake.base}/v1`;
      process.env.DEEPSEEK_API_KEY = "fake-key";
      try {
        const dsh = await getDriver("dsh");
        const ds = await dsh.create({ cwd: sb.cwd, model: "fake-model", baseUrl: `${fake.base}/v1`, apiKey: "fake-key", env: { DSH_HOME: process.env.DSH_HOME } });
        const dreply = await withTimeout(dsh.drive(ds, "1+1=?"), "dsh drive");
        assert.ok(String(dreply).includes("FAKE-REPLY"), `dsh reply: ${String(dreply).slice(0, 120)}`);
        await dsh.dispose(ds);
      } finally {
        delete process.env.DEEPSEEK_BASE_URL;
        delete process.env.DEEPSEEK_API_KEY;
        delete process.env.DSH_HOME;
      }

      // pi
      const piAgentDir = path.join(sb.piHome, "agent");
      await mkdir(piAgentDir, { recursive: true });
      await writeFile(path.join(piAgentDir, "models.json"), JSON.stringify({
        providers: {
          fake: {
            baseUrl: `${fake.base}/v1`,
            api: "openai-completions",
            models: [{ id: "fake-model", name: "fake-model", reasoning: false, input: ["text"], contextWindow: 32000, maxTokens: 4096 }],
          },
        },
      }));
      await writeFile(path.join(piAgentDir, "auth.json"), JSON.stringify({ fake: { type: "api_key", key: "fake-key" } }));
      process.env.PI_CODING_AGENT_DIR = piAgentDir;
      process.env.PI_MODEL = "fake-model";
      process.env.PI_PROVIDER = "fake";
      try {
        const pi = await getDriver("pi");
        const ps = await pi.create({ cwd: sb.cwd, model: "fake-model", provider: "fake" });
        const preply = await withTimeout(pi.drive(ps, "1+1=?"), "pi drive");
        assert.ok(String(preply).includes("FAKE-REPLY"), `pi reply: ${String(preply).slice(0, 120)}`);
        await pi.dispose(ps);
      } finally {
        delete process.env.PI_CODING_AGENT_DIR;
        delete process.env.PI_MODEL;
        delete process.env.PI_PROVIDER;
      }

      // opencode
      const ocPath = path.join(sb.cwd, "opencode.json");
      await writeFile(ocPath, JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          fake: {
            npm: "@ai-sdk/openai-compatible",
            name: "fake",
            options: { baseURL: `${fake.base}/v1`, apiKey: "fake-key" },
            models: { "fake-model": {} },
          },
        },
      }));
      try {
        const opencode = await getDriver("opencode");
        const os = await opencode.create({ cwd: sb.cwd, model: "fake-model", provider: "fake" });
        const oreply = await withTimeout(opencode.drive(os, "1+1=?"), "opencode drive");
        assert.ok(String(oreply).includes("FAKE-REPLY"), `opencode reply: ${String(oreply).slice(0, 120)}`);
        await opencode.dispose(os);
      } finally {
        await unlink(ocPath).catch(() => undefined);
      }

      // claude
      const cfgDir = path.join(sb.root, "claude-config");
      await mkdir(cfgDir, { recursive: true });
      const claude = await getDriver("claude");
      const cls = await claude.create({
        cwd: sb.cwd,
        model: "fake-model",
        settingSources: [],
        claudeConfigDir: cfgDir,
        env: {
          ANTHROPIC_BASE_URL: fake.base,
          ANTHROPIC_API_KEY: "fake-key",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        },
      });
      const clreply = await withTimeout(claude.drive(cls, "1+1=?"), "claude drive");
      assert.ok(String(clreply).includes("FAKE-REPLY"), `claude reply: ${String(clreply).slice(0, 200)}`);
      await claude.dispose(cls);

      const hits = await fake.hits();
      const total = Object.values(hits).reduce((a, b) => a + b, 0);
      assert.ok(total > 0, `假供应商零命中: ${JSON.stringify(hits)}`);
    });
  } finally {
    fake.kill();
  }
});
