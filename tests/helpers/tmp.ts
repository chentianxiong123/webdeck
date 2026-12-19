/** 测试临时目录：统一创建，进程退出时递归删除（移植自 agentlink test/helpers/tmp.js）。 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const created = new Set<string>();
let hooked = false;

function hookCleanup(): void {
  if (hooked) return;
  hooked = true;
  process.once("exit", () => {
    for (const dir of created) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // 尽力清理
      }
    }
    created.clear();
  });
}

export function makeTempDir(prefix: string): string {
  hookCleanup();
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.add(dir);
  return dir;
}
