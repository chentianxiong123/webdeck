/** 配置加载（TOML）+ 校验（zod）+ 旧平台配置复用。字段名保持与 AIweb2mcp 一致（snake_case）。 */

import fs from "node:fs";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import { ConfigError } from "./errors.ts";

const BrowserCfg = z.object({
  cdp_url: z.string().default("http://127.0.0.1:9222"),
  page_url_contains: z.string().default(""),
  platforms_data_path: z.string().default(""),
  platform_key: z.string().default(""),
  message_list_selector: z.string().default(""),
  assistant_selector: z.string().default(""),
  user_message_selector: z.string().default(""),
  conversation_mode: z.enum(["url", "title"]).default("url"),
  conversation_id_pattern: z.string().default(""),
  conversation_url_fmt: z.string().default(""),
  sidebar_item_selector: z.string().default('[class*="chat-history-item"]'),
  exclude_selectors: z.array(z.string()).default([]),
  generating_selector: z.string().default(""),
  done_text: z.string().default(""),
  answer_max_len: z.number().int().positive().default(4000),
  code_block_selector: z.string().default("pre code"),
  ready_selector: z.string().default(""),
  logged_in_selector: z.string().default(""),
  logged_out_selector: z.string().default(""),
  login_url_contains: z.string().default(""),
  input_selector: z.string().default(""),
  send_selector: z.string().default(""),
  poll_interval_s: z.number().positive().default(0.25),
  stable_rounds: z.number().int().min(1).default(3),
  fallback_stable_rounds: z.number().int().min(1).default(6),
  turn_timeout_s: z.number().positive().default(180),
  captcha_wait_s: z.number().min(0).default(60),
  typing_max_len: z.number().int().min(4).max(200).default(15),
  typing_delay_min_ms: z.number().int().min(5).max(2000).default(45),
  typing_delay_max_ms: z.number().int().min(5).max(5000).default(180),
}).strict();

const ModelCfg = z.object({
  base_url: z.string().default("http://127.0.0.1:8080/v1"),
  model: z.string().default(""),
  api_key: z.string().default(""),
  timeout_s: z.number().positive().default(60),
  temperature: z.number().default(0),
}).strict();

export const AgentCfg = z.object({
  mode: z.enum(["openai", "pi", "claude", "codex", "opencode", "dsh"]).default("openai"),
  session_mode: z.enum(["persistent", "ephemeral"]).default("persistent"),
  sandbox: z.boolean().default(true),
  sandbox_dir: z.string().default(""),
  model: z.string().default(""),
  provider: z.string().default(""),
  base_url: z.string().default(""),
  api_key: z.string().default(""),
  api: z.string().default(""),
  headers: z.record(z.string(), z.string()).default({}),
  env: z.record(z.string(), z.string()).default({}),
  max_tokens: z.number().int().positive().nullable().default(null),
  request_timeout_s: z.number().positive().nullable().default(null),
  dsh_home: z.string().default(""),
  profile: z.string().default("sdk-minimal"),
  session_file: z.string().default(""),
  permission_mode: z.string().default(""),
  allowed_tools: z.array(z.string()).default([]),
  disallowed_tools: z.array(z.string()).default([]),
  setting_sources: z.array(z.string()).nullable().default(null),
  claude_config_dir: z.string().default(""),
  codex_home: z.string().default(""),
  codex_sandbox: z.string().default(""),
  codex_approval: z.string().default(""),
  pi_tools: z.array(z.string()).default([]),
  pi_exclude_tools: z.array(z.string()).default([]),
  pi_no_tools: z.string().default(""),
  opencode_config: z.record(z.string(), z.any()).default({}),
}).strict();

const SchedulerCfg = z.object({
  max_rounds: z.number().int().min(1).default(2),
  timeout_s: z.number().positive().default(60),
  max_retries: z.number().int().min(0).max(3).default(1),
  cooldown_min_s: z.number().min(0).default(8),
  cooldown_max_s: z.number().min(0).default(20),
  max_rounds_per_day: z.number().int().min(1).default(40),
  platform_cooldown_s: z.number().min(0).default(300),
}).strict();

export type BrowserConfig = z.infer<typeof BrowserCfg>;
export type ModelConfig = z.infer<typeof ModelCfg>;
export type AgentConfig = z.infer<typeof AgentCfg>;
export type SchedulerConfig = z.infer<typeof SchedulerCfg>;

export interface TargetConfig {
  id: string;
  browser: BrowserConfig;
}

export interface AppConfig {
  workspace: string;
  state_dir: string;
  fence_job: string;
  fence_result: string;
  browser: BrowserConfig;
  targets: TargetConfig[];
  model: ModelConfig;
  agent: AgentConfig;
  agents: Record<string, AgentConfig>;
  scheduler: SchedulerConfig;
}

const OLD_FIELD_MAP: Record<string, string> = {
  input_selector: "input_selector",
  send_selector: "send_selector",
  message_list_selector: "message_list_selector",
  answer_selector: "assistant_selector",
  user_message_selector: "user_message_selector",
  exclude_selectors: "exclude_selectors",
  generating_selector: "generating_selector",
  done_text: "done_text",
  answer_max_len: "answer_max_len",
  fallback_stable_rounds: "fallback_stable_rounds",
  ready_selector: "ready_selector",
  logged_in_selector: "logged_in_selector",
  logged_out_selector: "logged_out_selector",
  conversation_id_pattern: "conversation_id_pattern",
  conversation_url_fmt: "conversation_url_fmt",
};

export function loadPlatformBrowserFields(dataPath: string, key: string): Record<string, unknown> {
  let data: any;
  try {
    data = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  } catch (e: any) {
    throw new ConfigError(`平台配置读取失败 ${dataPath}: ${e?.message || e}`);
  }
  if (!data || typeof data !== "object" || !(key in data)) {
    throw new ConfigError(`平台配置里没有 key=${JSON.stringify(key)}: ${dataPath}`);
  }
  const p = data[key];
  if (!p || typeof p !== "object") throw new ConfigError(`平台配置 ${key} 不是对象`);
  const out: Record<string, unknown> = {};
  for (const [oldKey, newKey] of Object.entries(OLD_FIELD_MAP)) {
    const v = p[oldKey];
    if (v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0)) out[newKey] = v;
  }
  // 商汤 URL 恒定无会话 id，续接标识 = 首条提问/侧边栏标题（与 AIweb2mcp SenseTimeDriver 对齐）
  if (String(key).toLowerCase().includes("sense")) out.conversation_mode = "title";
  return out;
}

export function defaultConfig(): AppConfig {
  return {
    workspace: process.cwd(),
    state_dir: path.resolve("state"),
    fence_job: "agentjob",
    fence_result: "agentresult",
    browser: BrowserCfg.parse({}),
    targets: [],
    model: ModelCfg.parse({}),
    agent: AgentCfg.parse({}),
    agents: {},
    scheduler: SchedulerCfg.parse({}),
  };
}

export function loadConfig(configPath?: string): AppConfig {
  const cwd = process.cwd();
  let baseDir = cwd;
  let raw: Record<string, any> = {};
  if (configPath) {
    const abs = path.resolve(configPath);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new ConfigError(`配置文件不存在: ${configPath}`);
    }
    baseDir = path.dirname(abs);
    try {
      raw = parseToml(fs.readFileSync(abs, "utf8")) as Record<string, any>;
    } catch (e: any) {
      throw new ConfigError(`配置文件读取失败: ${e?.message || e}`);
    }
  }

  const userRawBrowser: Record<string, any> = { ...(raw.browser || {}) };
  let rawBrowser: Record<string, any> = { ...userRawBrowser };
  if (rawBrowser.platform_key) {
    const dataPathRaw = String(rawBrowser.platforms_data_path || "");
    if (!dataPathRaw) {
      throw new ConfigError("browser.platform_key 需要同时配置 browser.platforms_data_path");
    }
    const dataPath = path.isAbsolute(dataPathRaw) ? dataPathRaw : path.join(baseDir, dataPathRaw);
    rawBrowser = { ...loadPlatformBrowserFields(dataPath, String(rawBrowser.platform_key)), ...rawBrowser };
  }

  try {
    const browser = BrowserCfg.parse(rawBrowser);
    const baseForTargets: Record<string, any> = { ...userRawBrowser };
    delete baseForTargets.platform_key;
    delete baseForTargets.platforms_data_path;
    const targetList: TargetConfig[] = [];
    const seenTargetIds = new Set<string>();
    const rawTargets = Array.isArray(raw.targets) ? raw.targets : [];
    for (const rawTarget of rawTargets) {
      if (!rawTarget || typeof rawTarget !== "object") throw new ConfigError("targets 每一项必须是表");
      const id = String((rawTarget as any).id || "").trim();
      if (!id) throw new ConfigError("targets[].id 不能为空");
      if (seenTargetIds.has(id)) throw new ConfigError(`targets id 重复: ${id}`);
      seenTargetIds.add(id);
      const targetFields: Record<string, any> = { ...(rawTarget as any) };
      delete targetFields.id;
      let targetBrowser: Record<string, any> = { ...baseForTargets, ...targetFields };
      if (targetFields.platform_key) {
        const dataPathRaw = String(targetFields.platforms_data_path || "");
        if (!dataPathRaw) throw new ConfigError(`target ${id}: platform_key 需要同时配置 platforms_data_path`);
        const dataPath = path.isAbsolute(dataPathRaw) ? dataPathRaw : path.join(baseDir, dataPathRaw);
        const platformFields = loadPlatformBrowserFields(dataPath, String(targetFields.platform_key));
        targetBrowser = { ...baseForTargets, ...platformFields, ...targetFields };
      }
      const parsedBrowser = BrowserCfg.parse(targetBrowser);
      if (!parsedBrowser.page_url_contains) {
        throw new ConfigError(`target ${id}: 必须配置 page_url_contains（指向要清）`);
      }
      targetList.push({ id, browser: parsedBrowser });
    }
    const model = ModelCfg.parse(raw.model || {});
    const agent = AgentCfg.parse(raw.agent || {});
    const agentsRaw = raw.agents && typeof raw.agents === "object" ? raw.agents : {};
    const agents: Record<string, AgentConfig> = {};
    for (const [name, val] of Object.entries(agentsRaw)) {
      if (!name || name === "default") throw new ConfigError("agents 名称不能为空或 default（default 使用 [agent] 段）");
      agents[name] = AgentCfg.parse(val || {});
    }
    const scheduler = SchedulerCfg.parse(raw.scheduler || {});
    const toAbs = (p: string) => (path.isAbsolute(p) ? p : path.resolve(baseDir, p));
    return {
      workspace: toAbs(String(raw.workspace ?? cwd)),
      state_dir: toAbs(String(raw.state_dir ?? "state")),
      fence_job: String(raw.fence_job ?? "agentjob"),
      fence_result: String(raw.fence_result ?? "agentresult"),
      browser,
      targets: targetList,
      model,
      agent,
      agents,
      scheduler,
    };
  } catch (e: any) {
    throw new ConfigError(`配置非法: ${e?.message || e}`);
  }
}


function tomlValue(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `[${v.map((x) => tomlValue(x)).join(", ")}]`;
  if (v && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>)
      .map(([k, val]) => `${/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k)} = ${tomlValue(val)}`);
    return `{ ${entries.join(", ")} }`;
  }
  return '""';
}

export function serializeConfigToml(cfg: AppConfig): string {
  const lines: string[] = [];
  lines.push(`workspace = ${tomlValue(cfg.workspace)}`);
  lines.push(`state_dir = ${tomlValue(cfg.state_dir)}`);
  lines.push(`fence_job = ${tomlValue(cfg.fence_job)}`);
  lines.push(`fence_result = ${tomlValue(cfg.fence_result)}`);
  for (const section of ["browser", "model", "agent", "scheduler"] as const) {
    lines.push("", `[${section}]`);
    const obj = cfg[section] as Record<string, unknown>;
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined || v === null) continue;
      lines.push(`${k} = ${tomlValue(v)}`);
    }
  }
  for (const t of cfg.targets || []) {
    lines.push("", "[[targets]]", `id = ${tomlValue(t.id)}`);
    for (const [k, v] of Object.entries(t.browser as Record<string, unknown>)) {
      if (v === undefined || v === null) continue;
      lines.push(`${k} = ${tomlValue(v)}`);
    }
  }
  for (const [name, ac] of Object.entries(cfg.agents || {})) {
    const header = /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name);
    lines.push("", `[agents.${header}]`);
    for (const [k, v] of Object.entries(ac as Record<string, unknown>)) {
      if (v === undefined || v === null) continue;
      lines.push(`${k} = ${tomlValue(v)}`);
    }
  }
  return lines.join("\n") + "\n";
}

export function saveConfigToml(cfg: AppConfig, configPath: string): void {
  const abs = path.resolve(configPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, serializeConfigToml(cfg), "utf8");
}
