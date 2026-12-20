#!/usr/bin/env node
/** webdeck CLI：doctor / parse / run。 */

import fs from "node:fs";
import process from "node:process";
import { makePool } from "./agents.ts";
import { openAllPages } from "./browser.ts";
import { PlaywrightChatPage } from "./chatpage.ts";
import { loadConfig, type AppConfig } from "./config.ts";
import { WebDeckError } from "./errors.ts";
import { MultiLoopRunner } from "./multi_loop.ts";
import { parseAgentJob, renderAgentJobBlock } from "./protocol.ts";
import { servePanel } from "./panel_server.ts";
import { driverNames } from "./drivers/index.ts";

const VERSION = "0.2.0";

function cmdDoctor(args: string[]): number {
  const cfgPath = argValue(args, "--config") || "config.toml";
  const cfg = loadConfig(cfgPath);
  const problems: string[] = [];
  if (!fs.existsSync(cfg.workspace) || !fs.statSync(cfg.workspace).isDirectory()) {
    problems.push(`workspace 不存在: ${cfg.workspace}`);
  }
  if (cfg.agent.mode === "openai" && !cfg.model.model) problems.push("model.model 未配置");
  for (const name of ["assistant_selector", "input_selector", "send_selector"] as const) {
    if (!(cfg.browser as any)[name]) problems.push(`browser.${name} 未配置`);
  }
  console.log(renderConfigLines(cfg));
  if (problems.length) {
    console.error("配置待补:");
    for (const p of problems) console.error(`- ${p}`);
  }
  return 0;
}

function renderConfigLines(value: unknown, prefix = ""): string {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const lines: string[] = [];
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) lines.push(renderConfigLines(v, key));
      else if (Array.isArray(v)) lines.push(`${key} = [${v.join(", ")}]`);
      else lines.push(`${key} = ${String(v)}`);
    }
    return lines.join("\n");
  }
  return `${prefix} = ${String(value)}`;
}

function cmdParse(args: string[]): number {
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) {
    console.error("用法: webdeck parse <file> [--fence agentjob]");
    return 1;
  }
  const fence = argValue(args, "--fence") || "agentjob";
  const text = fs.readFileSync(file, "utf8");
  const job = parseAgentJob(text, fence);
  if (!job) {
    console.error("未找到 agentjob 块");
    return 1;
  }
  console.log(renderAgentJobBlock(job));
  return 0;
}

async function runAsync(cfg: AppConfig, maxRounds: number | null): Promise<number> {
  const pool = makePool(cfg);
  const group = await openAllPages(cfg.browser, undefined, cfg.targets);
  try {
    const targets = group.pages.map(({ id, page, browser }) => {
      let platform = id.split("#")[0];
      try { platform = new URL(page.url()).host || platform; } catch { /* keep */ }
      return { id, platform, chat: new PlaywrightChatPage(page, browser) };
    });
    const multi = new MultiLoopRunner({ targets, config: cfg, execute: (task) => pool.run(task) });
    const rounds = await multi.run(maxRounds);
    console.log(`完成回灌: ${Object.entries(rounds).map(([id, n]) => `${id}=${n}`).join(", ")}`);
    return 0;
  } finally {
    await pool.close().catch(() => undefined);
    await group.close();
  }
}

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i >= 0 && i + 1 < args.length) return args[i + 1];
  const pref = `${name}=`;
  const hit = args.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length) : undefined;
}

function usage(): void {
  console.log(`webdeck ${VERSION}

真网页入口 + web 大模型大脑 + 本地小模型/agent 手脚

用法:
  webdeck doctor [--config config.toml]
  webdeck parse <file> [--fence agentjob]
  webdeck run [--config config.toml] [--max-rounds N]
  webdeck serve [--config config.toml] [--port 8787]
  webdeck --version

可用本地 agent 驱动: openai(直接模型), ${driverNames().join(", ")}`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (!argv.length || argv.includes("--help") || argv.includes("-h")) {
    usage();
    return;
  }
  if (argv.includes("--version")) {
    console.log(VERSION);
    return;
  }
  const [cmd, ...rest] = argv;
  let code = 0;
  if (cmd === "doctor") code = cmdDoctor(rest);
  else if (cmd === "parse") code = cmdParse(rest);
  else if (cmd === "serve") {
    await servePanel({
      configPath: argValue(rest, "--config") || "config.toml",
      port: argValue(rest, "--port") ? Number(argValue(rest, "--port")) : 8787,
      token: argValue(rest, "--token"),
    });
    return;
  }
  else if (cmd === "run") code = await (runAsync(
    loadConfig(argValue(rest, "--config") || "config.toml"),
    argValue(rest, "--max-rounds") ? Number(argValue(rest, "--max-rounds")) : null,
  ));
  else {
    console.error(`未知命令: ${cmd}`);
    usage();
    code = 1;
  }
  process.exitCode = code;
}

main().catch((e: unknown) => {
  if (e instanceof WebDeckError) {
    console.error(`错误: ${e.message}`);
  } else {
    console.error(e);
  }
  process.exitCode = 1;
});
