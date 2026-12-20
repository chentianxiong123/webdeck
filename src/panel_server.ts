/** 浏览器插件控制面板的本地 HTTP 服务：状态/配置读写 + 启动/停止 web 循环。 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import process from "node:process";
import { openAllPages, type CdpPages } from "./browser.ts";
import { PlaywrightChatPage } from "./chatpage.ts";
import { loadConfig, saveConfigToml, type AppConfig } from "./config.ts";
import { TabSupervisor } from "./tab_supervisor.ts";
import { makePool, type AgentPool } from "./agents.ts";

export interface PanelServerOptions {
  configPath: string;
  host?: string;
  port?: number;
  token?: string;
}

function publicConfig(cfg: AppConfig): Record<string, any> {
  const copy: any = structuredClone(cfg);
  if (copy.model?.api_key) copy.model.api_key = "••••••";
  if (copy.agent?.api_key) copy.agent.api_key = "••••••";
  for (const k of Object.keys(copy.agent?.headers || {})) copy.agent.headers[k] = "••••••";
  for (const ac of Object.values(copy.agents || {}) as any[]) {
    if (ac?.api_key) ac.api_key = "••••••";
    for (const k of Object.keys(ac?.headers || {})) ac.headers[k] = "••••••";
  }
  return copy;
}

function mergePatch(cfg: AppConfig, patch: any): AppConfig {
  const next: any = structuredClone(cfg);
  for (const key of ["workspace", "state_dir", "fence_job", "fence_result"]) {
    if (patch[key] !== undefined) next[key] = String(patch[key]);
  }
  for (const section of ["browser", "model", "agent", "scheduler"]) {
    const p = patch[section];
    if (!p || typeof p !== "object") continue;
    for (const [k, v] of Object.entries(p)) {
      if (k === "api_key" && v === "••••••") continue;
      next[section][k] = v;
    }
  }
  if (patch.agents && typeof patch.agents === "object") {
    next.agents = next.agents || {};
    for (const [name, cfgPatch] of Object.entries(patch.agents as Record<string, any>)) {
      if (!cfgPatch || typeof cfgPatch !== "object") continue;
      const merged: Record<string, any> = { ...(next.agents[name] || {}) };
      for (const [k, v] of Object.entries(cfgPatch)) {
        if (k === "api_key" && v === "••••••") continue;
        merged[k] = v;
      }
      next.agents[name] = merged;
    }
  }
  return next;
}

export class PanelServer {
  private configPath: string;
  private host: string;
  private port: number;
  private token: string;
  private server: http.Server | null = null;
  private cfg: AppConfig;
  private running = false;
  private runner: TabSupervisor | null = null;
  private pool: AgentPool | null = null;
  private group: CdpPages | null = null;
  private lastError = "";
  private lastRound = 0;
  private startedAt: string | null = null;

  constructor(opts: PanelServerOptions) {
    this.configPath = opts.configPath;
    this.host = opts.host || "127.0.0.1";
    this.port = opts.port ?? 8787;
    this.token = opts.token || process.env.WEBDECK_PANEL_TOKEN || crypto.randomBytes(16).toString("hex");
    this.cfg = loadConfig(opts.configPath);
  }

  private status(): Record<string, any> {
    const targets = this.runner?.status() || [];
    return {
      ok: true,
      running: this.running,
      started_at: this.startedAt,
      last_round: targets.reduce((n, t) => n + Number(t.rounds || 0), 0),
      last_error: this.lastError,
      mode: this.cfg.agent.mode,
      agents: ["default", ...Object.keys(this.cfg.agents || {})],
      targets,
      missing_targets: this.runner?.missingTargets() || [],
      paused_targets: this.runner?.pausedTargets() || [],
      cooldowns: this.runner?.cooldownStatus() || {},
      cdp_url: this.cfg.browser.cdp_url,
      config_path: this.configPath,
    };
  }

  getToken(): string {
    return this.token;
  }

  private async startLoop(): Promise<void> {
    if (this.running) throw new Error("已经在运行");
    this.cfg = loadConfig(this.configPath);
    this.lastError = "";
    this.lastRound = 0;
    const pool = makePool(this.cfg);
    this.pool = pool;
    let group: CdpPages | null = null;
    let runner: TabSupervisor;
    try {
      group = await openAllPages(this.cfg.browser, undefined, this.cfg.targets);
      this.group = group;
      runner = new TabSupervisor({
        config: this.cfg,
        group,
        execute: (task) => pool.run(task),
        pollIntervalMs: 1500,
      });
      await runner.start();
    } catch (e) {
      await pool.close().catch(() => undefined);
      await group?.close().catch(() => undefined);
      this.pool = null;
      this.group = null;
      throw e;
    }
    this.runner = runner;
    this.running = true;
    this.startedAt = new Date().toISOString();
  }

  private async stopLoop(): Promise<void> {
    this.runner?.stop();
    this.runner = null;
    this.running = false;
    const pool = this.pool;
    const group = this.group;
    this.pool = null;
    this.group = null;
    await Promise.resolve(pool?.close?.()).catch(() => undefined);
    await group?.close().catch(() => undefined);
  }

  private async readBody(req: http.IncomingMessage): Promise<any> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error("请求体不是合法 JSON");
    }
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const origin = String(req.headers.origin || "");
    const allowedOrigin = origin.startsWith("chrome-extension://") ? origin : "";
    const send = (status: number, data: unknown, extraHeaders: Record<string, string> = {}) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        ...(allowedOrigin ? { "Access-Control-Allow-Origin": allowedOrigin, "Vary": "Origin" } : {}),
        "Access-Control-Allow-Headers": "Content-Type, X-Webdeck-Token, Authorization",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        ...extraHeaders,
      });
      res.end(JSON.stringify(data));
    };
    if (origin && !allowedOrigin) return send(403, { ok: false, error: "Origin 不允许（仅 chrome-extension://）" });
    if (req.method === "OPTIONS") return send(204, {});
    const provided = String(req.headers["x-webdeck-token"] || "").replace(/^Bearer\s+/i, "") || String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (url.pathname.startsWith("/api/") && provided !== this.token) {
      return send(401, { ok: false, error: "缺少或错误的 X-Webdeck-Token" });
    }
    try {
      if (req.method === "GET" && url.pathname === "/api/status") return send(200, this.status());
      if (req.method === "GET" && url.pathname === "/api/config") {
        return send(200, { ok: true, config: publicConfig(this.cfg) });
      }
      if (req.method === "POST" && url.pathname === "/api/config") {
        const patch = await this.readBody(req);
        const next = mergePatch(this.cfg, patch);
        // 写盘后重新用 loadConfig 校验，失败则回滚
        const old = this.cfg;
        const oldText = fs.existsSync(this.configPath) ? fs.readFileSync(this.configPath, "utf8") : null;
        try {
          saveConfigToml(next, this.configPath);
          this.cfg = loadConfig(this.configPath);
        } catch (e) {
          if (oldText === null) fs.rmSync(this.configPath, { force: true });
          else fs.writeFileSync(this.configPath, oldText, "utf8");
          this.cfg = old;
          throw e;
        }
        return send(200, {
          ok: true,
          config: publicConfig(this.cfg),
          note: this.running ? "配置已保存；worker 数量/驱动变更在停止后重新启动生效" : "配置已保存",
        });
      }
      if (req.method === "POST" && url.pathname === "/api/start") {
        await this.startLoop();
        return send(200, this.status());
      }
      if (req.method === "POST" && url.pathname === "/api/stop") {
        await this.stopLoop();
        return send(200, { ...this.status(), note: "已请求停止（当前轮结束后退出）" });
      }
      if (req.method === "POST" && url.pathname === "/api/target/pause") {
        if (!this.runner) throw new Error("未运行");
        const body = await this.readBody(req);
        this.runner.pause(String(body.id || ""));
        return send(200, this.status());
      }
      if (req.method === "POST" && url.pathname === "/api/target/resume") {
        if (!this.runner) throw new Error("未运行");
        const body = await this.readBody(req);
        this.runner.resume(String(body.id || ""));
        await this.runner.reconcile();
        return send(200, this.status());
      }
      return send(404, { ok: false, error: "未知接口" });
    } catch (e: any) {
      return send(400, { ok: false, error: e?.message || String(e) });
    }
  }

  async listen(): Promise<{ host: string; port: number }> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => { void this.handle(req, res); });
      server.once("error", reject);
      server.listen(this.port, this.host, () => {
        this.server = server;
        const addr = server.address();
        const port = typeof addr === "object" && addr ? addr.port : this.port;
        resolve({ host: this.host, port });
      });
    });
  }

  async close(): Promise<void> {
    await this.stopLoop();
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => resolve());
    });
    this.server = null;
    await Promise.resolve(this.pool?.close?.()).catch(() => undefined);
    await this.group?.close().catch(() => undefined);
    this.pool = null;
    this.group = null;
    this.runner = null;
  }
}

export async function servePanel(opts: PanelServerOptions): Promise<void> {
  const srv = new PanelServer(opts);
  const { host, port } = await srv.listen();
  console.log(`webdeck 控制台服务已启动: http://${host}:${port}  (配置: ${opts.configPath})`);
  console.log(`token: ${srv.getToken()}`);
  const shutdown = () => {
    void srv.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
