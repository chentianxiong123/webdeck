import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PanelServer } from "../src/panel_server.ts";
import { mkTmp } from "./helpers.ts";

test("PanelServer：token 鉴权 + Origin 白名单", async () => {
  const dir = mkTmp();
  const cfgPath = path.join(dir, "config.toml");
  fs.writeFileSync(cfgPath, 'workspace = "."\n');
  const srv = new PanelServer({ configPath: cfgPath, port: 0, token: "tok123" });
  const { port } = await srv.listen();
  const base = `http://127.0.0.1:${port}`;
  try {
    const noToken = await fetch(`${base}/api/status`);
    assert.equal(noToken.status, 401);
    const badOrigin = await fetch(`${base}/api/status`, { headers: { Origin: "https://evil.example", "X-Webdeck-Token": "tok123" } });
    assert.equal(badOrigin.status, 403);
    const ok = await fetch(`${base}/api/status`, { headers: { "X-Webdeck-Token": "tok123" } });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).ok, true);
    const ext = await fetch(`${base}/api/status`, { headers: { Origin: "chrome-extension://abc", "X-Webdeck-Token": "tok123" } });
    assert.equal(ext.status, 200);
    assert.equal(ext.headers.get("access-control-allow-origin"), "chrome-extension://abc");
  } finally {
    await srv.close();
  }
});

test("PanelServer 错误契约：Bearer token、坏 JSON、未知路由、OPTIONS", async () => {
  const dir = mkTmp();
  const cfgPath = path.join(dir, "config.toml");
  fs.writeFileSync(cfgPath, 'workspace = "."\n');
  const srv = new PanelServer({ configPath: cfgPath, port: 0, token: "tok" });
  const { port } = await srv.listen();
  const base = `http://127.0.0.1:${port}`;
  try {
    const bearer = await fetch(`${base}/api/status`, { headers: { Authorization: "Bearer tok" } });
    assert.equal(bearer.status, 200);
    const wrong = await fetch(`${base}/api/status`, { headers: { "X-Webdeck-Token": "bad" } });
    assert.equal(wrong.status, 401);
    const badJson = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Webdeck-Token": "tok" },
      body: "{not json",
    });
    assert.equal(badJson.status, 400);
    const unknown = await fetch(`${base}/api/nope`, { headers: { "X-Webdeck-Token": "tok" } });
    assert.equal(unknown.status, 404);
    const preflight = await fetch(`${base}/api/status`, {
      method: "OPTIONS",
      headers: { Origin: "chrome-extension://xyz", "Access-Control-Request-Headers": "X-Webdeck-Token" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "chrome-extension://xyz");
    const evilPreflight = await fetch(`${base}/api/status`, { method: "OPTIONS", headers: { Origin: "https://evil" } });
    assert.equal(evilPreflight.status, 403);
  } finally {
    await srv.close();
  }
});
