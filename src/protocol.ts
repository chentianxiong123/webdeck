/** 最小文本块协议：一个任务块 = task + scope；回灌 = 原始结果文本。 */

import { z } from "zod";
import { ProtocolError } from "./errors.ts";

export const AgentJobSchema = z
  .object({
    task: z.string().min(1),
    scope: z.string().default(""),
  })
  .strict();

export type AgentJob = z.infer<typeof AgentJobSchema>;

function fencedPattern(lang: string): RegExp {
  return new RegExp("^```" + lang + "[ \\t]*\n([\\s\\S]*?)\n```[ \\t]*$", "gm");
}

export function extractFencedBlocks(text: string, lang: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const re = fencedPattern(lang);
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalized)) !== null) out.push(m[1].trim());
  return out;
}

function decodeValue(raw: string): string {
  const t = raw.trim();
  if (t.startsWith('"')) {
    if (!t.endsWith('"') || t.length < 2) throw new ProtocolError(`字符串未闭合: ${t}`);
    let out = "";
    for (let i = 1; i < t.length - 1; i += 1) {
      const ch = t[i];
      if (ch !== "\\") { out += ch; continue; }
      const n = t[i + 1];
      i += 1;
      switch (n) {
        case "n": out += "\n"; break;
        case "r": out += "\r"; break;
        case "t": out += "\t"; break;
        case "\\": out += "\\"; break;
        case '"': out += '"'; break;
        default: out += n ?? "";
      }
    }
    return out;
  }
  if (t.startsWith("'")) {
    if (!t.endsWith("'") || t.length < 2) throw new ProtocolError(`字符串未闭合: ${t}`);
    return t.slice(1, -1);
  }
  return t;
}

function quote(v: string): string {
  return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t") + '"';
}

/** 网页任务块只有两行：
 * ```agentjob
 * task = 找出 login 定义位置
 * scope = src/auth.ts
 * ```
 */
export function parseAgentJob(text: string, fenceLang = "agentjob"): AgentJob | null {
  const blocks = extractFencedBlocks(text, fenceLang);
  if (!blocks.length) return null;
  if (blocks.length > 1) throw new ProtocolError(`一次只允许一个 ${fenceLang} 块`);
  const out: Record<string, any> = {};
  for (const raw of blocks[0].split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([A-Za-z_][\w.]*)\s*=\s*(.*)$/.exec(line);
    if (!m) throw new ProtocolError(`不是 key = value 行: ${line}`);
    const key = m[1];
    if (key !== "task" && key !== "scope") throw new ProtocolError(`未知字段 ${key}`);
    if (out[key] !== undefined) throw new ProtocolError(`字段 ${key} 重复`);
    out[key] = decodeValue(m[2]);
  }
  const parsed = AgentJobSchema.safeParse(out);
  if (!parsed.success) throw new ProtocolError(`${fenceLang} 块不符合格式: ${parsed.error.message}`);
  return parsed.data;
}

export function renderAgentJobBlock(job: AgentJob, fenceLang = "agentjob"): string {
  const t = AgentJobSchema.parse(job);
  const lines = [`task = ${quote(t.task)}`];
  if (t.scope) lines.push(`scope = ${quote(t.scope)}`);
  return "```" + fenceLang + "\n" + lines.join("\n") + "\n```";
}

/** 回灌就是原始结果文本，唯一外壳是 agentresult 围栏。 */
export function renderResultMessage(text: string, fenceLang = "agentresult"): string {
  return `[webdeck-result]\n\n\`\`\`${fenceLang}\n${String(text ?? "").trim()}\n\`\`\`\n`;
}
