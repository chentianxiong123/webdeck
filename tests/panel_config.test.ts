import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PanelServer } from "../src/panel_server.ts";
import { loadConfig } from "../src/config.ts";
import { mkTmp } from "./helpers.ts";

test("PanelServer 配置读取/修改/写盘/密钥脱敏/非法回滚", async () => {
  const dir = mkTmp();
  const cfgPath = path.join(dir, "config.toml");
  fs.writeFileSync(cfgPath, 'workspace = "."\n[agent]\nmode = "pi"\nmodel = "m1"\n[model]\napi_key = "secret"\n[agents.coder]\nmode = "openai"\napi_key = "csecret"\n');
  const srv = new PanelServer({ configPath: cfgPath, port: 0, token: "t" });
  const { port } = await srv.listen();
  const base = `http://127.0.0.1:${port}`;
  const h = { "Content-Type": "application/json", "X-Webdeck-Token": "t" };
  try {
    const got = await (await fetch(`${base}/api/config`, { headers: h })).json();
    assert.equal(got.config.agent.model, "m1");
    assert.equal(got.config.model.api_key, "••••••");
    assert.equal(got.config.agents.coder.api_key, "••••••");

    const upd = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        scheduler: { cooldown_min_s: 1, cooldown_max_s: 2, max_rounds_per_day: 7 },
        model: { api_key: "••••••", model: "m2" },
        browser: { input_selector: "#inp" },
        agents: { coder: { api_key: "••••••", model: "coder2" } },
      }),
    });
    assert.equal(upd.status, 200);
    const body = await upd.json();
    assert.equal(body.config.model.model, "m2");
    assert.equal(body.config.model.api_key, "••••••");
    const disk = loadConfig(cfgPath);
    assert.equal(disk.model.api_key, "secret");
    assert.equal(disk.agents.coder.api_key, "csecret");
    assert.equal(disk.agents.coder.model, "coder2");
    assert.equal(disk.scheduler.cooldown_min_s, 1);
    assert.equal(disk.scheduler.max_rounds_per_day, 7);
    assert.equal(disk.browser.input_selector, "#inp");

    const bad = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({ scheduler: { max_rounds: 0 } }),
    });
    assert.equal(bad.status, 400);
    assert.equal(loadConfig(cfgPath).scheduler.max_rounds, 2);
  } finally {
    await srv.close();
  }
});
