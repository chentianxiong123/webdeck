/** 统一 agent SDK 驱动抽象（移植自 agentlink archive/old/src/drivers/index.js + driver-contracts.js）。 */

export interface ModelRef {
  provider: string;
  id: string;
  source: string;
}

export interface AgentDriver {
  name: string;
  create(opts: any): Promise<any>;
  drive(session: any, text: string): Promise<string>;
  history?(session: any, n?: number): Promise<any[]>;
  describeModel?(session: any): Promise<ModelRef | null>;
  captureSessionId?(session: any): string | null;
  dispose(session: any): Promise<void>;
}

const REGISTRY: Record<string, () => Promise<any>> = {
  pi: () => import("./pi.ts"),
  claude: () => import("./claude.ts"),
  codex: () => import("./codex.ts"),
  dsh: () => import("./dsh.ts"),
  opencode: () => import("./opencode.ts"),
};

export const DRIVER_CONTRACTS: Record<string, any> = {
  pi: {
    pkg: "@earendil-works/pi-coding-agent",
    exports: ["createAgentSession", "ModelRuntime", "resolveCliModel", "SessionManager"],
    members: { session: ["prompt", "dispose"] },
  },
  claude: {
    pkg: "@anthropic-ai/claude-agent-sdk",
    exports: ["query"],
    members: {},
  },
  codex: {
    pkg: "@openai/codex-sdk",
    exports: ["Codex"],
    members: { thread: ["run"] },
  },
  dsh: {
    pkg: "@deepseek-ai/dsh-sdk-client",
    exports: ["DeepSeekHarness"],
    members: { harness: ["run", "close"] },
  },
  opencode: {
    pkg: "@opencode/sdk",
    exports: ["OpenCode"],
    members: { host: ["close"] },
  },
};

export function driverNames(): string[] {
  return Object.keys(REGISTRY);
}

export async function getDriver(name: string): Promise<AgentDriver> {
  const load = REGISTRY[name];
  if (!load) throw new Error(`未知驱动 ${JSON.stringify(name)}（可用: ${driverNames().join(", ")}）`);
  const mod = await load();
  return mod.default as AgentDriver;
}

export function normalizeModel(raw: any): ModelRef | null {
  if (!raw) return null;
  const id = raw.id ?? raw.model ?? raw.modelId ?? "";
  if (!id) return null;
  return { provider: raw.provider ?? "", id: String(id), source: raw.source ?? "default" };
}

export function sameModel(a: ModelRef | null, b: ModelRef | null): boolean {
  if (!a || !b) return false;
  if (a.id !== b.id) return false;
  if (a.provider && b.provider) return a.provider === b.provider;
  return true;
}

export function extractLastAssistantText(messages: any): string {
  if (!Array.isArray(messages)) return String(messages ?? "");
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== "assistant") continue;
    const content = m.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      const texts = content
        .filter((b) => b && (b.type === "text" || typeof b.text === "string"))
        .map((b) => b.text)
        .filter(Boolean);
      if (texts.length) return texts.join("\n");
    }
  }
  return "";
}

export function probeDriverSdk(name: string, mod: any): { ok: boolean; missing: string[]; has: string[]; pkg: string } {
  const contract = DRIVER_CONTRACTS[name];
  if (!contract) return { ok: false, missing: [`未知驱动 ${name}`], has: [], pkg: "" };
  const missing = contract.exports
    .filter((k: string) => mod?.[k] === undefined)
    .map((k: string) => `${contract.pkg} 缺少导出 ${k}`);
  return {
    ok: missing.length === 0,
    missing,
    has: contract.exports.filter((k: string) => mod?.[k] !== undefined),
    pkg: contract.pkg,
  };
}

export function probeDriverHandle(name: string, handle: any): { ok: boolean; missing: string[] } {
  const contract = DRIVER_CONTRACTS[name];
  if (!contract) return { ok: false, missing: [`未知驱动 ${name}`] };
  const missing: string[] = [];
  for (const [key, methods] of Object.entries(contract.members || {})) {
    const target = handle?.[key] ?? (key in (handle || {}) ? handle : null) ?? handle;
    for (const m of methods as string[]) {
      if (typeof target?.[m] !== "function") {
        missing.push(`${contract.pkg} 句柄缺少方法 ${key}.${m}`);
      }
    }
  }
  return { ok: missing.length === 0, missing };
}
