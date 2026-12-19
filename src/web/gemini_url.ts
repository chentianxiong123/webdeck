/** Gemini 链接/标题/历史切片纯函数（移植自 webmcp-coder history-reader.ts）。 */

import { WebDeckError } from "../errors.ts";

export const DEFAULT_INSPECT_MAX_MESSAGES = 20;
const GEMINI_HOST_SUBSTRING = "gemini.google.com";
const GEMINI_WEB_URL = "https://gemini.google.com/app";
const CONVERSATION_ID_PATTERN = /^[a-zA-Z0-9_-]{4,128}$/u;
const GEMINI_PATH_PATTERN = /^(?:\/u\/(\d+))?\/app\/([a-zA-Z0-9_-]{4,128})\/?$/u;
const GENERIC_GEMINI_TITLES = new Set(["gemini", "google gemini", "bard", "google bard"]);

export type SubagentMessageRole = "user" | "assistant";

export interface RawExtractedMessage {
  readonly role: SubagentMessageRole;
  readonly text: string;
}

export interface SubagentConversationMessage {
  readonly index: number;
  readonly role: SubagentMessageRole;
  readonly text: string;
}

export interface SlicedConversationHistory {
  readonly messages: readonly SubagentConversationMessage[];
  readonly totalMessages: number;
  readonly truncated: boolean;
  readonly turnCount: number;
  readonly latestReply: string | null;
}

export function resolveGeminiConversationUrl(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) throw new WebDeckError("对话编号或网页链接不能为空。");
  if (CONVERSATION_ID_PATTERN.test(trimmed)) return `${GEMINI_WEB_URL}/${trimmed}`;
  const candidateUrl = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.startsWith("/")
      ? `https://${GEMINI_HOST_SUBSTRING}${trimmed}`
      : /^(?:u\/\d+\/)?app\//i.test(trimmed)
        ? `https://${GEMINI_HOST_SUBSTRING}/${trimmed}`
        : null;
  if (candidateUrl === null) throw new WebDeckError(`无效的 Gemini 对话编号或链接: "${trimmed}"`);
  let parsed: URL;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    throw new WebDeckError(`无法解析 Gemini 对话链接: "${trimmed}"`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new WebDeckError(`不支持的链接协议: "${parsed.protocol}"`);
  }
  if (parsed.hostname.toLowerCase() !== GEMINI_HOST_SUBSTRING) {
    throw new WebDeckError(`仅支持 ${GEMINI_HOST_SUBSTRING} 域名下的对话链接，收到 "${parsed.hostname}"`);
  }
  const match = GEMINI_PATH_PATTERN.exec(parsed.pathname);
  if (match === null || match[2] === undefined) {
    throw new WebDeckError("链接缺少具体对话编号，请提供形如 https://gemini.google.com/app/<对话编号> 的具体会话地址");
  }
  const accountSlot = match[1];
  const conversationId = match[2];
  const slotPrefix = accountSlot !== undefined && accountSlot !== "0" ? `/u/${accountSlot}` : "";
  return `https://${GEMINI_HOST_SUBSTRING}${slotPrefix}/app/${conversationId}`;
}

export function extractGeminiConversationId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() !== GEMINI_HOST_SUBSTRING) return null;
    const match = GEMINI_PATH_PATTERN.exec(parsed.pathname);
    return match?.[2] ?? null;
  } catch {
    return null;
  }
}

export function cleanGeminiPageTitle(rawTitle: string | null | undefined): string | null {
  if (rawTitle === null || rawTitle === undefined) return null;
  const normalized = rawTitle
    .replace(/\s*[-–—|·]\s*(?:Google\s+)?Gemini\s*$/iu, "")
    .replace(/^(?:Google\s+)?Gemini\s*[-–—|·]\s*/iu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (normalized.length === 0 || GENERIC_GEMINI_TITLES.has(normalized.toLowerCase())) return null;
  return normalized;
}

export function sliceConversationMessages(
  rawMessages: readonly RawExtractedMessage[],
  maxMessages = DEFAULT_INSPECT_MAX_MESSAGES,
): SlicedConversationHistory {
  const limit = Math.max(1, Math.min(100, Math.floor(maxMessages)));
  const cleaned: SubagentConversationMessage[] = [];
  let userCount = 0;
  let assistantCount = 0;
  let latestReply: string | null = null;
  for (const item of rawMessages) {
    const text = item.text.trim();
    if (text.length === 0) continue;
    if (item.role === "user") userCount += 1;
    else {
      assistantCount += 1;
      latestReply = text;
    }
    cleaned.push({ index: cleaned.length, role: item.role, text });
  }
  const totalMessages = cleaned.length;
  const truncated = totalMessages > limit;
  const messages = truncated ? cleaned.slice(totalMessages - limit) : cleaned;
  return { messages, totalMessages, truncated, turnCount: Math.max(userCount, assistantCount), latestReply };
}
