/** 测试沙箱组件：目录级隔离（移植自 agentlink archive/old/test/helpers/sandbox.js）。
 *
 * 定位：把 agent 的会话盘 + 工作区 + 命令执行全关进一次性 tmpdir，跑完即毁；
 * 不污染真数据环境。诚实边界：不是内核级隔离（子进程仍以当前 UID 跑），
 * 用路径边界校验 + dispose 清理 + 子进程尽力回收来兜底。
 *
 * 环境变量（dispose 时恢复）：
 *   WEBDECK_PI_HOME / WEBDECK_CLAUDE_HOME / WEBDECK_CODEX_HOME → 沙箱内
 *   TEST_SANDBOX_ROOT → 沙箱根
 */

import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve as pathResolve } from "node:path";

interface PrevEnv {
  pi?: string;
  claude?: string;
  codex?: string;
  sandboxRoot?: string;
  piNewSession?: string;
}

function prevEnv(): PrevEnv {
  return {
    pi: process.env.WEBDECK_PI_HOME,
    claude: process.env.WEBDECK_CLAUDE_HOME,
    codex: process.env.WEBDECK_CODEX_HOME,
    sandboxRoot: process.env.TEST_SANDBOX_ROOT,
    piNewSession: process.env.WEBDECK_PI_NEW_SESSION,
  };
}

function restoreEnv(prev: PrevEnv): void {
  const map: Record<string, string | undefined> = {
    WEBDECK_PI_HOME: prev.pi,
    WEBDECK_CLAUDE_HOME: prev.claude,
    WEBDECK_CODEX_HOME: prev.codex,
    TEST_SANDBOX_ROOT: prev.sandboxRoot,
    WEBDECK_PI_NEW_SESSION: prev.piNewSession,
  };
  for (const [k, v] of Object.entries(map)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

export interface SandboxOptions {
  seedPi?: boolean;
  seedClaude?: boolean;
  seedCodex?: boolean;
  piModel?: string;
  piProvider?: string;
  claudeModel?: string;
  codexModel?: string;
  preSeed?: Record<string, string>;
  strict?: boolean;
}

export class TestSandbox {
  root: string;
  workDir: string;
  strict: boolean;
  disposed = false;
  private prev: PrevEnv;
  private childPids = new Set<number>();
  private _killActions = 0;

  private constructor(root: string, prev: PrevEnv, workDir: string, strict: boolean) {
    this.root = root;
    this.prev = prev;
    this.workDir = workDir;
    this.strict = strict;
  }

  static async create(opts: SandboxOptions = {}): Promise<TestSandbox> {
    const root = await mkdtemp(join(tmpdir(), "webdeck-sbx-"));
    const prev = prevEnv();
    const workDir = join(root, "work");
    await mkdir(workDir, { recursive: true });

    process.env.WEBDECK_PI_HOME = join(root, "pi");
    process.env.WEBDECK_PI_NEW_SESSION = "1";
    process.env.WEBDECK_CLAUDE_HOME = join(root, "claude");
    process.env.WEBDECK_CODEX_HOME = join(root, "codex");
    process.env.TEST_SANDBOX_ROOT = root;

    const sb = new TestSandbox(root, prev, workDir, opts.strict !== false);
    if (opts.preSeed) {
      for (const [rel, content] of Object.entries(opts.preSeed)) {
        const p = sb.resolveInWork(rel);
        await mkdir(join(p, ".."), { recursive: true });
        await writeFile(p, content);
      }
    }
    if (opts.seedPi) await sb.seedPi(opts.piModel || "fake-pi-model", opts.piProvider || "fake-provider");
    if (opts.seedClaude) await sb.seedClaude(opts.claudeModel || "fake-claude-model");
    if (opts.seedCodex) await sb.seedCodex(opts.codexModel || "fake-codex-model");
    return sb;
  }

  async seedPi(modelId = "fake-pi-model", provider = "fake-provider"): Promise<string> {
    const dir = join(this.root, "pi", "agent", "sessions", "--tmp--");
    await mkdir(dir, { recursive: true });
    const id = "seed-pi-session-0001";
    const lines = [
      { type: "session", version: 3, id, timestamp: new Date().toISOString(), cwd: "/tmp" },
      { type: "model_change", id: "mc1", parentId: null, timestamp: new Date().toISOString(), provider, modelId },
    ];
    await writeFile(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return id;
  }

  async seedClaude(model = "fake-claude-model", slug = "-tmp"): Promise<string> {
    const dir = join(this.root, "claude", "projects", slug);
    await mkdir(dir, { recursive: true });
    const id = "seed-claude-session-0001";
    const lines = [
      { type: "assistant", message: { role: "assistant", model, content: [{ type: "text", text: "ok" }] }, sessionId: id },
    ];
    await writeFile(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return id;
  }

  async seedCodex(model = "fake-codex-model"): Promise<string> {
    const dir = join(this.root, "codex", "sessions");
    await mkdir(dir, { recursive: true });
    const id = "seed-codex-thread-0001";
    const lines = [
      { type: "turn_context", payload: { model }, timestamp: new Date().toISOString() },
      { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "text", text: "ok" }] } },
    ];
    await writeFile(join(dir, `rollout-${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return id;
  }

  get piSessionsRoot(): string { return join(this.root, "pi", "agent", "sessions"); }
  get claudeProjectsRoot(): string { return join(this.root, "claude", "projects"); }
  get codexSessionsRoot(): string { return join(this.root, "codex", "sessions"); }
  get piHome(): string { return join(this.root, "pi"); }
  get claudeHome(): string { return join(this.root, "claude"); }
  get codexHome(): string { return join(this.root, "codex"); }
  get cwd(): string { return this.workDir; }
  get killActions(): number { return this._killActions; }

  resolveInWork(rel: string): string {
    if (typeof rel !== "string" || !rel) throw new Error("resolveInWork 需要非空字符串路径");
    if (isAbsolute(rel)) throw new Error(`路径逃逸沙箱(绝对路径): ${rel}`);
    const abs = pathResolve(this.workDir, rel);
    if (!abs.startsWith(this.workDir + "/") && abs !== this.workDir) {
      throw new Error(`路径逃逸沙箱(.. 穿越): ${rel}`);
    }
    return abs;
  }

  exec(
    cmd: string,
    args: string[] = [],
    o: { timeoutMs?: number } = {},
  ): Promise<{ stdout: string; stderr: string; exitCode: number; pid: number }> {
    const timeoutMs = o.timeoutMs ?? 8000;
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { cwd: this.workDir, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
      if (child.pid) this.childPids.add(child.pid);
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      child.stdout.on("data", (c) => { stdout += c; });
      child.stderr.on("data", (c) => { stderr += c; });
      const timer = setTimeout(() => {
        timedOut = true;
        this._killActions += 1;
        child.kill("SIGKILL");
        reject(new Error(`exec 超时(${timeoutMs}ms)被杀: ${cmd} ${args.join(" ")}`));
      }, timeoutMs);
      child.on("close", (code) => {
        clearTimeout(timer);
        if (timedOut) return;
        resolve({ stdout: String(stdout), stderr: String(stderr), exitCode: code ?? 0, pid: child.pid ?? -1 });
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  async readWork(rel: string): Promise<string | null> {
    try {
      return await readFile(this.resolveInWork(rel), "utf8");
    } catch {
      return null;
    }
  }

  async listWork(): Promise<string[]> {
    try {
      return await readdir(this.workDir);
    } catch {
      return [];
    }
  }

  async dispose(): Promise<{ killedPids: number; dirRemoved: boolean }> {
    if (this.disposed) return { killedPids: 0, dirRemoved: true };
    this.disposed = true;

    let killedPids = 0;
    for (const pid of this.childPids) {
      try {
        process.kill(pid, "SIGKILL");
        killedPids += 1;
        this._killActions += 1;
      } catch {
        // 已退出，正常
      }
    }

    restoreEnv(this.prev);
    const root = this.root;
    await rm(root, { recursive: true, force: true });

    let dirRemoved = true;
    try {
      await stat(root);
      dirRemoved = false;
    } catch {
      // 删除成功
    }
    return { killedPids, dirRemoved };
  }
}

export async function withSandbox<T>(opts: SandboxOptions, fn: (sb: TestSandbox) => Promise<T> | T): Promise<T> {
  const sb = await TestSandbox.create(opts);
  try {
    return await fn(sb);
  } finally {
    await sb.dispose();
  }
}
