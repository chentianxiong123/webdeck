import { makeTempDir } from "./helpers/tmp.ts";
import { ResultItemSchema, TaskSchema, AgentJobSchema, type ResultItem, type Task } from "../src/protocol.ts";

export function mkTmp(prefix = "webdeck-test-"): string {
  return makeTempDir(prefix);
}

export function mkTask(obj: Record<string, any>): Task {
  return TaskSchema.parse({ type: "collect", goal: "test-goal", acceptance: "test-acceptance", ...obj });
}

export function mkJob(obj: Record<string, any>): any {
  const jobs = (obj.jobs || []).map((j: any) => ({ goal: "test-goal", acceptance: "test-acceptance", ...j }));
  return AgentJobSchema.parse({ ...obj, jobs });
}

export function item(task_id: string, status: string, extra: Record<string, any> = {}): ResultItem {
  return ResultItemSchema.parse({ task_id, status, ...extra });
}
