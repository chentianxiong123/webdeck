import { makeTempDir } from "./helpers/tmp.ts";
import { AgentJobSchema, type AgentJob } from "../src/protocol.ts";
import { defaultConfig, type AppConfig } from "../src/config.ts";

export function mkTmp(prefix = "webdeck-test-"): string {
  return makeTempDir(prefix);
}

export function mkTask(obj: Partial<AgentJob> = {}): AgentJob {
  return AgentJobSchema.parse({ task: "test-task", scope: "test-scope", ...obj });
}

export const mkJob = mkTask;

export function cfgFor(dir: string, over: Partial<AppConfig> = {}): AppConfig {
  const cfg = defaultConfig();
  cfg.workspace = dir;
  cfg.state_dir = `${dir}/state`;
  cfg.scheduler = { ...cfg.scheduler, max_rounds: 3, timeout_s: 5, max_retries: 0, cooldown_min_s: 0, cooldown_max_s: 0, max_rounds_per_day: 100 };
  Object.assign(cfg, over);
  return cfg;
}
