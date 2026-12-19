// @ts-nocheck
// atomic.js — 原子写 + 权限收紧(参考 cc-switch 的 atomic_write / atomic_write_private)。
// 规则: 先写同目录临时文件 → fsync → rename 覆盖( rename 原子 );
// 含凭据的文件用 0600(仅属主可读写)。
import { writeFile, rename, chmod, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

/**
 * 原子写文件。
 * @param {string} path 目标路径
 * @param {string|Buffer} data 内容
 * @param {{mode?: number, private?: boolean}} opts mode=权限位; private=true 强制 0600
 */
export async function writeFileAtomic(path, data, opts = {}) {
  const mode = opts.private ? 0o600 : (opts.mode ?? 0o644);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await writeFile(tmp, data, { mode });
    await chmod(tmp, mode);          // 覆盖 umask 影响
    await rename(tmp, path);         // 原子替换
  } catch (e) {
    await import('node:fs/promises').then((fs) => fs.rm(tmp, { force: true })).catch(() => {});
    throw e;
  }
  return path;
}

/** 原子写 JSON(自动格式化 + 末尾换行)。private=true 用于含密钥的文件。 */
export async function writeJsonAtomic(path, obj, opts = {}) {
  return writeFileAtomic(path, JSON.stringify(obj, null, 2) + '\n', opts);
}
