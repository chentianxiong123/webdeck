// @ts-nocheck
// isolation.js — 运行时外围完全隔离(用户设计 2026-12-17)。
//
// 「agent 只提供会话文件和运行时, 其他外围我们包」:
//   - 配置目录: 我们自己的 sandbox(不读用户真配置)
//   - 凭据:     只从用户目录复制「凭据文件」一次(API key 这类必须有的), 不吃用户配置
//   - 会话:     仍归 agent 自己(共享会话存储, 保证 resume/续用)
//
// 隔离根目录: <dataDir>/sandbox (可用 WEBDECK_SANDBOX 覆盖)。
import { existsSync, mkdirSync, copyFileSync, symlinkSync, readFileSync } from 'node:fs';
import { join, resolve, dirname, isAbsolute } from 'node:path';
import os from 'node:os';

export const HOME = os.homedir();

/** 隔离根目录: WEBDECK_SANDBOX > <dataDir>/sandbox */
export function sandboxRoot(dataDir = './data', env = process.env) {
  if (env.WEBDECK_SANDBOX) return resolve(env.WEBDECK_SANDBOX);
  return join(resolve(dataDir || './data'), 'sandbox');
}

/** 某厂商隔离目录(可配: sandbox.dirs.<vendor> > <root>/<vendor>)。 */
export function vendorPath(root, vendor, override = '') {
  if (override) {
    const abs = isAbsolute(override) ? override : resolve(root, override);
    mkdirSync(abs, { recursive: true });
    return abs;
  }
  return vendorDir(root, vendor);
}

/** 某厂商的隔离目录(自动建)。 */
export function vendorDir(root, vendor) {
  const dir = join(root, vendor);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 复制单个文件(只用于凭据/模型目录这类必须继承的东西)。 */
export function copyIfExists(src, dest) {
  try {
    if (!src || !existsSync(src)) return false;
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    return true;
  } catch {
    return false;
  }
}

/** 目录软链(会话存储共享给 agent 自己; 已存在则跳过)。 */
export function linkDirIfExists(src, dest) {
  try {
    if (!src || !existsSync(src)) return false;
    if (existsSync(dest)) return false;
    mkdirSync(dirname(dest), { recursive: true });
    symlinkSync(src, dest, 'dir');
    return true;
  } catch {
    return false;
  }
}

/** 读 JSON(容错)。 */
export function readJson(file, fallback = null) {
  try {
    if (!existsSync(file)) return fallback;
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** 解析 env 里的逗号列表。 */
export function envList(value) {
  if (!value) return null;
  const list = String(value).split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : null;
}

// ---------- 各厂商隔离布局(集中一处, 各驱动只管用) ----------

/** Claude: 配置目录 ours; 凭据复制; projects(会话存储)软链回用户目录(保证 resume)。 */
export function claudeSandbox(root, opts = {}) {
  const dir = vendorPath(root, 'claude', opts.dir);
  if (opts.inheritCredentials !== false) {
    copyIfExists(join(HOME, '.claude', '.credentials.json'), join(dir, '.credentials.json'));
  }
  if (opts.inheritSessions !== false) {
    linkDirIfExists(join(HOME, '.claude', 'projects'), join(dir, 'projects'));
  }
  return dir;
}

/** Codex: CODEX_HOME ours; auth.json 复制; sessions(线程存储)软链回用户目录。 */
export function codexSandbox(root, opts = {}) {
  const dir = vendorPath(root, 'codex', opts.dir);
  if (opts.inheritCredentials !== false) {
    copyIfExists(join(HOME, '.codex', 'auth.json'), join(dir, 'auth.json'));
  }
  if (opts.inheritSessions !== false) {
    linkDirIfExists(join(HOME, '.codex', 'sessions'), join(dir, 'sessions'));
  }
  return dir;
}

/** Pi: agentDir ours(配置/扩展/settings); auth.json + models.json 复制(凭据/模型目录)。 */
export function piSandbox(root, opts = {}) {
  const dir = vendorPath(root, 'pi', opts.dir);
  if (opts.inheritCredentials !== false) {
    copyIfExists(join(HOME, '.pi', 'agent', 'auth.json'), join(dir, 'auth.json'));
    copyIfExists(join(HOME, '.pi', 'agent', 'models.json'), join(dir, 'models.json'));
  }
  return dir;
}

/** OpenCode: config 目录 ours; 凭据复制。 */
export function opencodeSandbox(root, opts = {}) {
  const dir = vendorPath(root, 'opencode', opts.dir);
  if (opts.inheritCredentials !== false) {
    copyIfExists(join(HOME, '.local', 'share', 'opencode', 'auth.json'), join(dir, 'auth.json'));
    copyIfExists(join(HOME, '.config', 'opencode', 'auth.json'), join(dir, 'auth.json'));
  }
  return dir;
}

/** dsh: 假 HOME ours; 原目录复制(配置/凭据)。 */
export function dshSandbox(root, opts = {}) {
  const dir = vendorPath(root, 'dsh', opts.dir);
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  copyIfExists(join(HOME, '.dsh', 'config.json'), join(home, '.dsh', 'config.json'));
  copyIfExists(join(HOME, '.dsh', 'auth.json'), join(home, '.dsh', 'auth.json'));
  // 真实认证在 .credentials.yaml(不是 auth.json); dsh.conf 也是配置。
  copyIfExists(join(HOME, '.dsh', '.credentials.yaml'), join(home, '.dsh', '.credentials.yaml'));
  copyIfExists(join(HOME, '.dsh', 'dsh.conf'), join(home, '.dsh', 'dsh.conf'));
  return { dir, home };
}
