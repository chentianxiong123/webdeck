/** 幂等去重状态与审计日志（JSON / JSONL 落盘）。 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function blockKey(turnKey: string, canonicalBlock: string): string {
  return crypto.createHash("sha256").update(`${turnKey}\n${canonicalBlock}`, "utf8").digest("hex").slice(0, 24);
}

export class StateStore {
  private claimsPath: string;
  private auditPath: string;
  private conversationPath: string;
  private dailyPath: string;
  private claims: Record<string, Record<string, unknown>>;
  private now: () => number;

  constructor(stateDir: string, opts: { now?: () => number } = {}) {
    this.claimsPath = path.join(stateDir, "claims.json");
    this.auditPath = path.join(stateDir, "audit.jsonl");
    this.conversationPath = path.join(stateDir, "conversation.json");
    this.dailyPath = path.join(stateDir, "daily.json");
    this.now = opts.now ?? (() => Date.now() / 1000);
    this.claims = this.loadClaims();
  }

  private loadClaims(): Record<string, Record<string, unknown>> {
    try {
      const data = JSON.parse(fs.readFileSync(this.claimsPath, "utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) return {};
      return data;
    } catch {
      return {};
    }
  }

  private saveClaims(): void {
    fs.mkdirSync(path.dirname(this.claimsPath), { recursive: true });
    const tmp = `${this.claimsPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.claims, null, 2), "utf8");
    fs.renameSync(tmp, this.claimsPath);
  }

  tryClaim(key: string, meta: Record<string, unknown> = {}): boolean {
    if (key in this.claims) return false;
    this.claims[key] = { ts: this.now(), ...meta };
    this.saveClaims();
    return true;
  }

  claimed(key: string): boolean {
    return key in this.claims;
  }

  audit(event: string, fields: Record<string, unknown> = {}): void {
    fs.mkdirSync(path.dirname(this.auditPath), { recursive: true });
    const rec = { ts: this.now(), event, ...fields };
    fs.appendFileSync(this.auditPath, JSON.stringify(rec) + "\n", "utf8");
  }

  getConversation(): Record<string, any> | null {
    try {
      const data = JSON.parse(fs.readFileSync(this.conversationPath, "utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) return null;
      return {
        cid: String(data.cid || ""),
        url: String(data.url || ""),
        calls: Number(data.calls || 0),
        title: String(data.title || ""),
      };
    } catch {
      return null;
    }
  }

  bindConversation(cid: string, url: string, title = ""): Record<string, any> {
    const prev = this.getConversation() || { cid: "", url: "", calls: 0, title: "" };
    const next = {
      cid: cid || prev.cid,
      url: url || prev.url,
      title: title || prev.title,
      calls: prev.calls,
      updated_at: this.now(),
    };
    this.saveConversation(next);
    return next;
  }

  touchConversation(): Record<string, any> {
    const prev = this.getConversation() || { cid: "", url: "", title: "", calls: 0 };
    const next = { ...prev, calls: Number(prev.calls || 0) + 1, updated_at: this.now() };
    this.saveConversation(next);
    return next;
  }

  private todayKey(): string {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  getDailyRounds(): number {
    try {
      const data = JSON.parse(fs.readFileSync(this.dailyPath, "utf8"));
      return Number(data?.[this.todayKey()] || 0);
    } catch {
      return 0;
    }
  }

  addDailyRound(): number {
    let data: Record<string, any> = {};
    try {
      data = JSON.parse(fs.readFileSync(this.dailyPath, "utf8")) || {};
    } catch {
      data = {};
    }
    const day = this.todayKey();
    data[day] = Number(data[day] || 0) + 1;
    fs.mkdirSync(path.dirname(this.dailyPath), { recursive: true });
    const tmp = `${this.dailyPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, this.dailyPath);
    return data[day];
  }

  private saveConversation(data: Record<string, any>): void {
    fs.mkdirSync(path.dirname(this.conversationPath), { recursive: true });
    const tmp = `${this.conversationPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, this.conversationPath);
  }
}
