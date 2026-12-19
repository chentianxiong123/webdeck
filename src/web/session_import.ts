/** 会话接管/同步纯函数（移植自 webmcp-coder sessions/session-import.ts；不依赖 DB/浏览器）。 */

import { extractGeminiConversationId } from "./gemini_url.ts";
import { buildSessionTitle } from "./prompt_builder.ts";

const IMPORTED_TITLE_PREFIX = "接管会话 ";

export interface WebProviderLike {
  resolveConversationUrl(input: string): string;
}

export interface ConversationInspectionSnapshotLike {
  readonly conversationUrl: string;
  readonly title: string | null;
  readonly isGenerating: boolean;
  readonly hasPendingConfirm: boolean;
  readonly progressText: string | null;
  readonly messages: ReadonlyArray<{ readonly role: string; readonly text: string }>;
}

export interface SubagentSessionLike {
  readonly sessionId?: string;
  readonly status: string;
  readonly provider?: string;
  readonly projectAlias?: string;
  readonly mode?: string;
  readonly model?: string;
  readonly title?: string;
  readonly conversationUrl: string | null;
  readonly turnCount?: number;
  readonly progressText?: string | null;
  readonly lastReply?: string | null;
}

export function buildImportedSessionFallbackTitle(conversationUrl: string): string {
  const extractedId = extractGeminiConversationId(conversationUrl);
  if (extractedId !== null) return `${IMPORTED_TITLE_PREFIX}${extractedId}`;
  return `${IMPORTED_TITLE_PREFIX}${buildSessionTitle(conversationUrl, 40)}`;
}

export function normalizeUrlForMatching(provider: WebProviderLike, rawUrl: string): string {
  try {
    return provider.resolveConversationUrl(rawUrl);
  } catch {
    return rawUrl.trim().replace(/\/+$/u, "");
  }
}

export function findMatchingActiveSession<T extends SubagentSessionLike>(
  sessions: readonly T[],
  provider: WebProviderLike,
  targetUrl: string,
): T | null {
  const normalizedTarget = normalizeUrlForMatching(provider, targetUrl);
  for (const session of sessions) {
    if (session.status === "closed" || session.conversationUrl === null) continue;
    if (normalizeUrlForMatching(provider, session.conversationUrl) === normalizedTarget) return session;
  }
  return null;
}

export function deriveSyncedSessionTitle(params: {
  readonly currentTitle: string;
  readonly snapshot: ConversationInspectionSnapshotLike;
  readonly preserveExplicitTitle: boolean;
}): string {
  const { currentTitle, snapshot, preserveExplicitTitle } = params;
  const trimmedCurrent = currentTitle.trim();
  if (preserveExplicitTitle && trimmedCurrent.length > 0) return trimmedCurrent;
  if (snapshot.title !== null && snapshot.title.trim().length > 0) {
    return buildSessionTitle(snapshot.title, 60);
  }
  const isFallbackTitle = trimmedCurrent.length === 0 || trimmedCurrent.startsWith(IMPORTED_TITLE_PREFIX);
  if (isFallbackTitle) {
    const firstUserMessage = snapshot.messages.find((item) => item.role === "user");
    if (firstUserMessage !== undefined) return buildSessionTitle(firstUserMessage.text, 60);
  }
  return trimmedCurrent.length > 0 ? trimmedCurrent : buildImportedSessionFallbackTitle(snapshot.conversationUrl);
}

export function deriveSyncedSessionStatus(
  currentStatus: string,
  snapshot: Pick<ConversationInspectionSnapshotLike, "isGenerating" | "hasPendingConfirm">,
): string {
  if (currentStatus === "closed") return "closed";
  return snapshot.isGenerating || snapshot.hasPendingConfirm ? "running" : "idle";
}

export function deriveSyncedProgressText(
  snapshot: Pick<ConversationInspectionSnapshotLike, "isGenerating" | "hasPendingConfirm" | "progressText">,
): string | null {
  if (snapshot.hasPendingConfirm) return snapshot.progressText ?? "等待网页端权限或执行计划确认";
  if (snapshot.isGenerating) return snapshot.progressText ?? "网页子代理执行中…";
  return null;
}
