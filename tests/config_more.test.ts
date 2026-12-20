import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ConfigError } from "../src/errors.ts";
import { defaultConfig, loadConfig, loadPlatformBrowserFields } from "../src/config.ts";
import { mkTmp } from "./helpers.ts";

test("defaultConfig 关键默认值", () => {
  const c = defaultConfig();
  assert.equal(c.browser.stable_rounds, 3);
  assert.equal(c.browser.fallback_stable_rounds, 6);
  assert.equal(c.browser.typing_max_len, 15);
  assert.equal(c.agent.mode, "openai");
  assert.equal(c.agent.sandbox, true);
  assert.equal(c.scheduler.max_rounds_per_day, 40);
  assert.equal(c.scheduler.cooldown_min_s, 8);
  assert.equal(c.scheduler.cooldown_max_s, 20);
  assert.equal(c.scheduler.max_retries, 1);
  assert.equal(c.fence_job, "agentjob");
});

test("loadConfig 相对路径解析 + 自定义段", () => {
  const dir = mkTmp();
  const abs = path.join(dir, "config.toml");
  fs.writeFileSync(abs, [
    'workspace = "work"',
    'state_dir = "st"',
    "[agent]",
    'mode = "pi"',
    'model = "m1"',
    "sandbox = false",
    "[scheduler]",
    "max_rounds = 4",
    "max_retries = 0",
    "cooldown_min_s = 1",
    "cooldown_max_s = 2",
    "max_rounds_per_day = 15",
  ].join("\n"));
  const cfg = loadConfig(abs);
  assert.equal(cfg.workspace, path.join(dir, "work"));
  assert.equal(cfg.state_dir, path.join(dir, "st"));
  assert.equal(cfg.agent.mode, "pi");
  assert.equal(cfg.agent.sandbox, false);
  assert.equal(cfg.scheduler.max_rounds, 4);
  assert.equal(cfg.scheduler.max_retries, 0);
  assert.equal(cfg.scheduler.cooldown_min_s, 1);
  assert.equal(cfg.scheduler.max_rounds_per_day, 15);
});

test("loadConfig 报错路径", () => {
  assert.throws(() => loadConfig("/no/such/config.toml"), ConfigError);
  const dir = mkTmp();
  const bad = path.join(dir, "bad.toml");
  fs.writeFileSync(bad, "not = [toml");
  assert.throws(() => loadConfig(bad), ConfigError);
  const unknown = path.join(dir, "unknown.toml");
  fs.writeFileSync(unknown, '[browser]\nno_such_field = 1\n');
  assert.throws(() => loadConfig(unknown), ConfigError);
  const badMode = path.join(dir, "badmode.toml");
  fs.writeFileSync(badMode, '[agent]\nmode = "nope"\n');
  assert.throws(() => loadConfig(badMode), ConfigError);
  const keyNoPath = path.join(dir, "keynopath.toml");
  fs.writeFileSync(keyNoPath, '[browser]\nplatform_key = "deepseek"\n');
  assert.throws(() => loadConfig(keyNoPath), ConfigError);
  const badNum = path.join(dir, "badnum.toml");
  fs.writeFileSync(badNum, "[scheduler]\nmax_rounds = 0\n");
  assert.throws(() => loadConfig(badNum), ConfigError);
});

test("loadPlatformBrowserFields 错误与空字段过滤", () => {
  const dir = mkTmp();
  const p = path.join(dir, "p.json");
  fs.writeFileSync(p, JSON.stringify({ k: { input_selector: "textarea", generating_selector: "", exclude_selectors: [] } }));
  assert.deepEqual(loadPlatformBrowserFields(p, "k"), { input_selector: "textarea" });
  assert.throws(() => loadPlatformBrowserFields(p, "nope"), ConfigError);
  fs.writeFileSync(p, "not json");
  assert.throws(() => loadPlatformBrowserFields(p, "k"), ConfigError);
});

test("命名 agents：[agents.*] 解析、与 default 合并、禁用 default 名、序列化往返", async () => {
  const { serializeConfigToml } = await import("../src/config.ts");
  const dir = mkTmp();
  const p = path.join(dir, "config.toml");
  fs.writeFileSync(p, [
    "[agent]",
    'mode = "openai"',
    '[agents.coder]',
    'mode = "pi"',
    'model = "agnes/agnes-3.0-flash"',
    'provider = "cpa"',
    '[agents.reviewer]',
    'mode = "openai"',
    'model = "m2"',
  ].join("\n"));
  const cfg = loadConfig(p);
  assert.equal(cfg.agent.mode, "openai");
  assert.equal(cfg.agents.coder.mode, "pi");
  assert.equal(cfg.agents.coder.provider, "cpa");
  assert.equal(cfg.agents.reviewer.model, "m2");
  const back = loadConfig(p);
  if (false) assert.ok(back);
  const p2 = path.join(dir, "roundtrip.toml");
  fs.writeFileSync(p2, serializeConfigToml(cfg));
  const rt = loadConfig(p2);
  assert.equal(rt.agents.coder.model, "agnes/agnes-3.0-flash");
  assert.equal(rt.agents.reviewer.mode, "openai");

  const bad = path.join(dir, "bad.toml");
  fs.writeFileSync(bad, "[agents.default]\nmode = \"openai\"\n");
  assert.throws(() => loadConfig(bad), ConfigError);
});

test("targets：每 target 独立 browser 覆盖 + 平台选择器合并 + 序列化往返 + 校验", async () => {
  const { serializeConfigToml } = await import("../src/config.ts");
  const dir = mkTmp();
  const pf = path.join(dir, "platforms.json");
  fs.writeFileSync(pf, JSON.stringify({
    sensetime: { input_selector: "textarea", answer_selector: ".st-ans", user_message_selector: ".st-user", conversation_id_pattern: "/chat/([^/]+)" },
    doubao: { input_selector: ".db-in", answer_selector: ".db-ans", user_message_selector: ".db-user" },
  }));
  const cp = path.join(dir, "config.toml");
  fs.writeFileSync(cp, [
    "[browser]",
    'cdp_url = "http://127.0.0.1:9222"',
    'stable_rounds = 3',
    '',
    "[[targets]]",
    'id = "st-chat"',
    'page_url_contains = "chat.sensetime.com"',
    'platforms_data_path = "platforms.json"',
    'platform_key = "sensetime"',
    'conversation_mode = "title"',
    'answer_max_len = 1234',
    '',
    "[[targets]]",
    'id = "db-chat"',
    'page_url_contains = "www.doubao.com"',
    'platforms_data_path = "platforms.json"',
    'platform_key = "doubao"',
    'stable_rounds = 5',
  ].join("\n"));
  const cfg = loadConfig(cp);
  assert.equal(cfg.targets.length, 2);
  assert.equal(cfg.targets[0].id, "st-chat");
  assert.equal(cfg.targets[0].browser.input_selector, "textarea");
  assert.equal(cfg.targets[0].browser.assistant_selector, ".st-ans");
  assert.equal(cfg.targets[0].browser.conversation_mode, "title");
  assert.equal(cfg.targets[0].browser.answer_max_len, 1234);
  assert.equal(cfg.targets[0].browser.cdp_url, "http://127.0.0.1:9222");
  assert.equal(cfg.targets[1].id, "db-chat");
  assert.equal(cfg.targets[1].browser.input_selector, ".db-in");
  assert.equal(cfg.targets[1].browser.assistant_selector, ".db-ans");
  assert.equal(cfg.targets[1].browser.stable_rounds, 5);
  assert.equal(cfg.targets[1].browser.conversation_mode, "url");
  // 两 target 的 selector 不能相互串
  assert.notEqual(cfg.targets[0].browser.assistant_selector, cfg.targets[1].browser.assistant_selector);

  const out = path.join(dir, "roundtrip.toml");
  fs.writeFileSync(out, serializeConfigToml(cfg));
  const rt = loadConfig(out);
  assert.equal(rt.targets.length, 2);
  assert.equal(rt.targets[0].browser.assistant_selector, ".st-ans");
  assert.equal(rt.targets[1].browser.assistant_selector, ".db-ans");
  assert.equal(rt.targets[1].browser.stable_rounds, 5);

  const dup = path.join(dir, "dup.toml");
  fs.writeFileSync(dup, '[[targets]]\nid = "a"\npage_url_contains = "x"\n[[targets]]\nid = "a"\npage_url_contains = "y"\n');
  assert.throws(() => loadConfig(dup), ConfigError);
  const noUrl = path.join(dir, "nourl.toml");
  fs.writeFileSync(noUrl, '[[targets]]\nid = "a"\n');
  assert.throws(() => loadConfig(noUrl), ConfigError);
  const noId = path.join(dir, "noid.toml");
  fs.writeFileSync(noId, '[[targets]]\npage_url_contains = "x"\n');
  assert.throws(() => loadConfig(noId), ConfigError);
  const noData = path.join(dir, "nodata.toml");
  fs.writeFileSync(noData, '[[targets]]\nid = "a"\npage_url_contains = "x"\nplatform_key = "sensetime"\n');
  assert.throws(() => loadConfig(noData), ConfigError);
});
