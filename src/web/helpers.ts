/** 纯辅助函数（移植自 webmcp-coder plugins/webmcp-subagent/src/sessions/helpers.ts）。 */

import { stat } from "node:fs/promises";
import { join } from "node:path";

export interface ActivityLogEntry {
  readonly timestamp: string;
  readonly toolName: string;
  readonly targetSummary: string;
  readonly status: string;
  readonly durationMs?: number;
}

export interface SubagentToolChange {
  readonly toolName: string;
  readonly targetSummary: string;
  readonly status: string;
  readonly durationMs?: number;
}

export interface ZodIssueLike {
  readonly path: ReadonlyArray<string | number>;
  readonly message: string;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function hasPersistedBrowserProfile(profileDir: string): Promise<boolean> {
  const markers = [
    join(profileDir, "Local State"),
    join(profileDir, "Default", "Preferences"),
    join(profileDir, "Default", "Cookies"),
    join(profileDir, "Default", "Network", "Cookies"),
  ];
  for (const marker of markers) {
    if (await pathExists(marker)) return true;
  }
  return false;
}

export function extractToolChangesFromLogs(logs: readonly ActivityLogEntry[]): SubagentToolChange[] {
  const ordered = [...logs].sort((left, right) => left.timestamp.localeCompare(right.timestamp));
  return ordered.map((entry) => ({
    toolName: entry.toolName,
    targetSummary: entry.targetSummary,
    status: entry.status,
    durationMs: entry.durationMs,
  }));
}

export function formatSubagentResultSummary(
  reply: string,
  toolChangeCount: number,
  autoConfirmedCount: number,
): string {
  const preview = reply.replace(/\s+/gu, " ").trim();
  const clipped = preview.length > 140 ? `${preview.slice(0, 139)}…` : preview;
  const parts = [`工具调用 ${toolChangeCount} 次`];
  if (autoConfirmedCount > 0) parts.push(`自动确认 ${autoConfirmedCount} 次`);
  if (clipped.length > 0) parts.push(clipped);
  return parts.join(" · ");
}

export function formatZodIssues(issues: readonly ZodIssueLike[]): string {
  return issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    })
    .join("; ");
}
