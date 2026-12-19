/** 网页子代理提示词构造（移植自 webmcp-coder plugins/webmcp-subagent/src/sessions/prompt-builder.ts）。 */

export type PermissionScope = "read" | "write" | "deleteMove" | "exec";
export type SubagentExecutionMode = "chat" | "task";

export interface ProjectPermissions {
  read: boolean;
  write: boolean;
  deleteMove: boolean;
  exec: boolean;
}

export interface ProjectConfig {
  alias: string;
  description: string;
  permissions: ProjectPermissions;
}

export interface BuildSubagentPromptParams {
  readonly project: ProjectConfig;
  readonly userPrompt: string;
  readonly isNewSession: boolean;
  readonly publicMcpUrl: string | null;
  readonly mode?: SubagentExecutionMode | undefined;
}

const ORDERED_SCOPES: readonly PermissionScope[] = ["read", "write", "deleteMove", "exec"];

const SCOPE_DESCRIPTIONS: Readonly<Record<PermissionScope, string>> = {
  read: "read（读取/列目录/搜索/Git 只读）",
  write: "write（新建/覆盖/局部编辑文件）",
  deleteMove: "deleteMove（删除/移动/重命名路径）",
  exec: "exec（项目目录内执行命令）",
};

function splitPermissions(permissions: ProjectPermissions): { granted: PermissionScope[]; denied: PermissionScope[] } {
  const granted: PermissionScope[] = [];
  const denied: PermissionScope[] = [];
  for (const scope of ORDERED_SCOPES) {
    if (permissions[scope]) granted.push(scope);
    else denied.push(scope);
  }
  return { granted, denied };
}

export function buildSubagentPrompt(params: BuildSubagentPromptParams): string {
  const trimmedPrompt = params.userPrompt.trim();
  const { project, isNewSession, publicMcpUrl } = params;
  if (!isNewSession) {
    return [
      `[会话续接 · 目标项目: ${project.alias}]`,
      `请继续在项目 "${project.alias}" 内完成以下要求，完成后简明列出本次修改文件与执行结果。`,
      "",
      trimmedPrompt,
    ].join("\n");
  }
  const { granted, denied } = splitPermissions(project.permissions);
  const grantedText = granted.length > 0 ? granted.map((scope) => SCOPE_DESCRIPTIONS[scope]).join("、") : "无";
  const deniedText = denied.length > 0 ? denied.join(", ") : "无";
  const headerLines = ["[Web MCP Coder 子代理任务指令]", `目标项目别名: ${project.alias}`];
  const description = project.description.trim();
  if (description.length > 0) headerLines.push(`项目说明: ${description}`);
  headerLines.push(`已开放权限: ${grantedText}`, `未开放权限: ${deniedText}`);
  const trimmedMcpUrl = publicMcpUrl?.trim() ?? "";
  if (trimmedMcpUrl.length > 0) headerLines.push(`编程 MCP 地址: ${trimmedMcpUrl}`);
  const mode = params.mode ?? "chat";
  headerLines.push(
    "执行约束:",
    `1. 仅使用已挂载的远程编程 MCP 工具操作项目 "${project.alias}"（所有项目工具参数 project 均传 "${project.alias}"），禁止触碰其他项目。`,
    "2. 请遵守上述权限档位，不要尝试调用未开放权限对应的操作。",
  );
  if (mode === "task") {
    headerLines.push(
      "3. 当前为云端沙箱任务模式：可充分使用云端虚拟机完成多步骤代码分析、脚本验证与测试，并与已挂载的远程 MCP 工具配合交付最终结果。",
      "4. 完成所有代码阅读、修改或验证后，直接输出清晰简短的改动摘要（涉及文件、关键修改、命令结果与遗留风险）。",
    );
  } else {
    headerLines.push(
      "3. 完成所有代码阅读、修改或验证后，直接输出清晰简短的改动摘要（涉及文件、关键修改、命令结果与遗留风险）。",
    );
  }
  headerLines.push("", "--- 任务内容 ---", trimmedPrompt);
  return headerLines.join("\n");
}

export function buildSessionTitle(userPrompt: string, maxLength = 60): string {
  const firstLine = userPrompt
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? "未命名会话";
  if (firstLine.length <= maxLength) return firstLine;
  return `${firstLine.slice(0, Math.max(1, maxLength - 1))}…`;
}
