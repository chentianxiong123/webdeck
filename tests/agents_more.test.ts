import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { DriverClient, buildDriverOptions, makeClient } from "../src/agents.ts";
import { defaultConfig } from "../src/config.ts";
import { LocalModelClient } from "../src/subagent.ts";

test("buildDriverOptions 映射配置", () => {
  const cfg = defaultConfig();
  cfg.workspace = "/w";
  cfg.state_dir = "/s";
  cfg.agent = {
    ...cfg.agent,
    mode: "pi",
    sandbox: true,
    model: "m1",
    provider: "p1",
    base_url: "http://u",
    api_key: "k1",
    headers: { H: "1" },
    env: { E: "2" },
    codex_home: "/ch",
    dsh_home: "/dh",
    profile: "sdk-minimal",
    session_file: "/sf",
    claude_config_dir: "/cc",
    permission_mode: "plan",
    allowed_tools: ["read"],
    disallowed_tools: ["bash"],
    setting_sources: ["user"],
    codex_sandbox: "read-only",
    codex_approval: "never",
    pi_tools: ["read"],
    pi_exclude_tools: ["bash"],
    pi_no_tools: "all",
    opencode_config: { a: 1 },
  };
  const o = buildDriverOptions(cfg);
  assert.equal(o.cwd, "/w");
  assert.equal(o.model, "m1");
  assert.equal(o.provider, "p1");
  assert.equal(o.baseUrl, "http://u");
  assert.equal(o.apiKey, "k1");
  assert.deepEqual(o.headers, { H: "1" });
  assert.equal(o.env.E, "2");
  assert.equal(o.env.CODEX_HOME, "/ch");
  assert.equal(o.sandbox, path.resolve("/s/sandbox"));
  assert.equal(o.dshHome, "/dh");
  assert.equal(o.profile, "sdk-minimal");
  assert.equal(o.sessionFile, "/sf");
  assert.equal(o.claudeConfigDir, "/cc");
  assert.equal(o.permissions.permissionMode, "plan");
  assert.deepEqual(o.permissions.allowedTools, ["read"]);
  assert.deepEqual(o.permissions.disallowedTools, ["bash"]);
  assert.deepEqual(o.permissions.settingSources, ["user"]);
  assert.equal(o.permissions.sandboxMode, "read-only");
  assert.equal(o.permissions.approvalPolicy, "never");
  assert.deepEqual(o.permissions.tools, ["read"]);
  assert.deepEqual(o.permissions.excludeTools, ["bash"]);
  assert.equal(o.permissions.noTools, "all");
  assert.deepEqual(o.permissions.config, { a: 1 });

  cfg.agent.sandbox = false;
  assert.equal(buildDriverOptions(cfg).sandbox, undefined);
});

test("makeClient 工厂与 DriverClient 未知驱动报错", async () => {
  const cfg = defaultConfig();
  const local = makeClient(cfg);
  assert.ok(local instanceof LocalModelClient);
  cfg.agent.mode = "pi";
  const client = makeClient(cfg);
  assert.ok(client instanceof DriverClient);
  await client.close?.();
  const bad = new DriverClient("nope", {});
  await assert.rejects(() => bad.chatJson("s", "u"), /未知驱动/);
});
