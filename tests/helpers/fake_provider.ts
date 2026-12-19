/** 假多协议 LLM 供应商启动器（移植自 agentlink archive/old/test/fake-drive.test.js startFake）。 */

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { makeTempDir } from "./tmp.ts";

export interface FakeProvider {
  base: string;
  hits(): Promise<Record<string, number>>;
  kill(): void;
  hitsFile: string;
}

const HERE = import.meta.dirname;

export async function startFakeProvider(): Promise<FakeProvider> {
  const dir = makeTempDir("webdeck-fake-");
  const hitsFile = path.join(dir, "hits.json");
  const child: ChildProcess = spawn(
    process.execPath,
    [path.join(HERE, "fake_provider_server.ts")],
    {
      env: { ...process.env, FAKE_PORT: "0", FAKE_HITS_FILE: hitsFile, NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("fake provider 5s 没起来")), 5000);
    child.stdout!.on("data", (d: Buffer) => {
      const m = /FAKE_PROVIDER_READY (\d+)/.exec(String(d));
      if (m) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${m[1]}`);
      }
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
  return {
    base,
    hitsFile,
    kill: () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // 已退出
      }
    },
    async hits(): Promise<Record<string, number>> {
      try {
        return JSON.parse(fs.readFileSync(hitsFile, "utf8"));
      } catch {
        return {};
      }
    },
  };
}
