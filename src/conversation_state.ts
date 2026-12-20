/** 会话级状态目录：每个 (平台, 会话 cid/url) 一个独立 StateStore；所有会话平等持久化，切换会话不覆盖旧会话状态。 */

import crypto from "node:crypto";
import path from "node:path";
import type { AppConfig } from "./config.ts";
import { StateStore } from "./state.ts";

function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_") || "default";
}

export function conversationStore(
  cfg: AppConfig,
  platform: string,
  info: { cid?: string; url?: string },
): StateStore {
  const key = String(info.cid || info.url || "");
  const digest = crypto.createHash("sha256").update(`${platform}\n${key}`).digest("hex").slice(0, 16);
  const dir = path.join(cfg.state_dir, "conversations", safeName(platform || "default"), digest);
  return new StateStore(dir);
}
