/** 验证层：不信模型自报，逐字引文 / 路径安全 / diff apply 校验。 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { VerificationError } from "./errors.ts";
import type { CollectResult, Quote, RewriteResult } from "./protocol.ts";

function realpathIfExists(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

export function safePath(workspace: string, rel: string): string {
  const root = realpathIfExists(path.resolve(workspace));
  const candidate = path.resolve(root, rel);
  const resolved = realpathIfExists(candidate);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new VerificationError(`路径越出 workspace: ${rel}`);
  }
  return resolved;
}

export function parseLoc(loc: string): [string, number | null] {
  const idx = loc.lastIndexOf(":");
  if (idx >= 0) {
    const tail = loc.slice(idx + 1);
    if (/^\d+$/.test(tail)) return [loc.slice(0, idx), Number(tail)];
  }
  return [loc, null];
}

export function verifyCollectResult(result: CollectResult, workspace: string): CollectResult {
  if (result.status !== "found") return result;
  if (!result.found) throw new VerificationError("status=found 但 found=false");
  if (!result.quotes.length) throw new VerificationError("found=true 但未提供引文");
  const verified: Quote[] = [];
  for (const quote of result.quotes) {
    const [rel] = parseLoc(quote.loc);
    if (!quote.text) throw new VerificationError(`空引文: ${quote.loc}`);
    const p = safePath(workspace, rel);
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) {
      throw new VerificationError(`引文文件不存在: ${rel}`);
    }
    const content = fs.readFileSync(p, "utf8");
    const idx = content.indexOf(quote.text);
    if (idx < 0) throw new VerificationError(`引文未逐字出现: ${quote.loc}`);
    const actualLine = content.slice(0, idx).split("\n").length;
    verified.push({ loc: `${rel}:${actualLine}`, text: quote.text });
  }
  return { ...result, quotes: verified };
}

export function extractDiffPaths(diff: string): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const line of diff.split("\n")) {
    if (!line.startsWith("+++ ") && !line.startsWith("--- ")) continue;
    let raw = line.slice(4).trim();
    if (raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);
    if (raw === "/dev/null") continue;
    if (raw.startsWith("a/") || raw.startsWith("b/")) raw = raw.slice(2);
    if (!seen.has(raw)) {
      seen.add(raw);
      paths.push(raw);
    }
  }
  return paths;
}

export function verifyRewriteResult(result: RewriteResult, workspace: string): RewriteResult {
  if (result.status !== "ok" || !result.applied) return result;
  if (!result.diff.trim()) throw new VerificationError("applied=true 但 diff 为空");
  const paths = extractDiffPaths(result.diff);
  if (!paths.length) throw new VerificationError("diff 没有文件头");
  for (const rel of paths) safePath(workspace, rel);
  const proc = spawnSync(
    "git",
    ["-C", workspace, "apply", "--check", "--whitespace=nowarn", "-"],
    { input: result.diff, encoding: "utf8" },
  );
  if (proc.status !== 0) {
    throw new VerificationError(`diff 无法应用: ${(proc.stderr || "").trim().slice(0, 300)}`);
  }
  return result;
}
