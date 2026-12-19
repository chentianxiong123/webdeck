import { execFile } from 'node:child_process';
import { SubagentError } from '../errors.ts';

const WINDOWS_LAUNCH_TIMEOUT_MS = 15_000;
const INTERACTIVE_WINDOW_STATION = 'winsta0';
const INTERACTIVE_DESKTOP_NAME = 'default';

export interface WindowsDesktopContext {
  readonly windowStation: string;
  readonly desktop: string;
}

export type WindowsBrowserLaunchOutcome =
  | {
      readonly status: 'launched';
      readonly pid: number | null;
    }
  | {
      readonly status: 'non_interactive_desktop';
      readonly desktop: WindowsDesktopContext;
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 按 Win32 CommandLineToArgvW 规则转义单个命令行参数，
 * 避免 Windows PowerShell 5.1 Start-Process 拼接数组时把含空格的用户目录拆断。
 */
export function quoteWindowsArgument(arg: string): string {
  if (arg.length === 0) {
    return '""';
  }
  if (!/[\s"]/u.test(arg)) {
    return arg;
  }

  let escaped = '"';
  let pendingBackslashes = 0;

  for (const ch of arg) {
    if (ch === '\\') {
      pendingBackslashes += 1;
      continue;
    }
    if (ch === '"') {
      escaped += '\\'.repeat(pendingBackslashes * 2 + 1);
      escaped += '"';
      pendingBackslashes = 0;
      continue;
    }
    if (pendingBackslashes > 0) {
      escaped += '\\'.repeat(pendingBackslashes);
      pendingBackslashes = 0;
    }
    escaped += ch;
  }

  if (pendingBackslashes > 0) {
    escaped += '\\'.repeat(pendingBackslashes * 2);
  }
  escaped += '"';
  return escaped;
}

export function formatWindowsArgumentList(args: readonly string[]): string {
  return args.map((arg) => quoteWindowsArgument(arg)).join(' ');
}

/**
 * 仅当当前进程位于用户物理屏幕对应的 WinSta0\Default 桌面时，弹出的 GUI 浏览器才对用户可见。
 */
export function isInteractiveWindowsDesktop(context: WindowsDesktopContext): boolean {
  return (
    context.windowStation.trim().toLowerCase() === INTERACTIVE_WINDOW_STATION &&
    context.desktop.trim().toLowerCase() === INTERACTIVE_DESKTOP_NAME
  );
}

export function formatNonInteractiveDesktopError(desktop: WindowsDesktopContext): string {
  const fullDesktop = `${desktop.windowStation}\\${desktop.desktop}`;
  return `当前后台服务运行在隔离或非交互 Windows 桌面（${fullDesktop}）中，无法把登录浏览器窗口弹出到你的屏幕。请先在设置页关闭后台服务（或结束旧后台进程），再从系统普通终端（如 PowerShell / Windows Terminal）或直接双击桌面客户端重新启动后，再点击登录。`;
}

export function parseWindowsBrowserLaunchOutput(stdout: string): WindowsBrowserLaunchOutcome {
  const lines = stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line === undefined) {
      continue;
    }
    if (/^\d+$/u.test(line)) {
      return {
        status: 'launched',
        pid: Number.parseInt(line, 10),
      };
    }

    try {
      const parsed: unknown = JSON.parse(line);
      if (!isPlainRecord(parsed)) {
        continue;
      }
      if (
        parsed.status === 'non_interactive_desktop' &&
        typeof parsed.windowStation === 'string' &&
        typeof parsed.desktop === 'string'
      ) {
        return {
          status: 'non_interactive_desktop',
          desktop: {
            windowStation: parsed.windowStation.trim(),
            desktop: parsed.desktop.trim(),
          },
        };
      }
      if (parsed.status === 'launched') {
        const rawPid = parsed.pid;
        const pid =
          typeof rawPid === 'number' && Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null;
        return {
          status: 'launched',
          pid,
        };
      }
    } catch {
      // 忽略非 JSON 杂项输出，继续检查其他行
    }
  }

  return {
    status: 'launched',
    pid: null,
  };
}

/**
 * 构造单次 PowerShell 启动脚本：
 * 1. 先探测当前线程所在的 Windows 窗口站与桌面名；若处于隔离虚拟桌面或系统服务会话则直接阻断并返回原因，避免静默拉起不可见僵尸浏览器；
 * 2. 通过环境变量传入可执行路径与已完成 Win32 转义的参数串，以 Start-Process -WindowStyle Normal 拉起前台可见窗口。
 */
export function buildWindowsLaunchScript(): string {
  return [
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '$probeCode = @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'using System.Text;',
    'public static class WmcDesktopProbe {',
    '  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr GetProcessWindowStation();',
    '  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr GetThreadDesktop(uint dwThreadId);',
    '  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();',
    '  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]',
    '  public static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, byte[] pvInfo, int nLength, out int lpnLengthNeeded);',
    '  public static string ReadName(IntPtr handle) {',
    '    if (handle == IntPtr.Zero) return "";',
    '    int needed = 0;',
    '    GetUserObjectInformation(handle, 2, null, 0, out needed);',
    '    if (needed <= 0) return "";',
    '    byte[] buffer = new byte[needed];',
    '    if (!GetUserObjectInformation(handle, 2, buffer, needed, out needed)) return "";',
    "    return Encoding.Unicode.GetString(buffer).TrimEnd('\\0');",
    '  }',
    '}',
    '"@',
    '$wsName = ""',
    '$dtName = ""',
    'try {',
    '  if (-not ("WmcDesktopProbe" -as [type])) { Add-Type -TypeDefinition $probeCode }',
    '  $wsName = [WmcDesktopProbe]::ReadName([WmcDesktopProbe]::GetProcessWindowStation())',
    '  $dtName = [WmcDesktopProbe]::ReadName([WmcDesktopProbe]::GetThreadDesktop([WmcDesktopProbe]::GetCurrentThreadId()))',
    '} catch {}',
    'if ($wsName -and $dtName -and ($wsName -ine "WinSta0" -or $dtName -ine "Default")) {',
    '  @{ status = "non_interactive_desktop"; windowStation = $wsName; desktop = $dtName } | ConvertTo-Json -Compress',
    '  exit 0',
    '}',
    '$exe = $env:WMC_LOGIN_BROWSER_EXE',
    '$argStr = $env:WMC_LOGIN_BROWSER_ARGS_STR',
    'if ([string]::IsNullOrEmpty($argStr)) {',
    '  $proc = Start-Process -FilePath $exe -WindowStyle Normal -PassThru',
    '} else {',
    '  $proc = Start-Process -FilePath $exe -ArgumentList $argStr -WindowStyle Normal -PassThru',
    '}',
    '$pidValue = if ($null -ne $proc) { $proc.Id } else { $null }',
    '@{ status = "launched"; pid = $pidValue } | ConvertTo-Json -Compress',
  ].join('\n');
}

/**
 * Windows 后台守护进程通常以隐藏窗口（SW_HIDE / CREATE_NO_WINDOW）运行；直接 spawn GUI 浏览器会继承隐藏标记导致窗口不可见。
 * 通过 PowerShell 先核验当前确处于可交互桌面（WinSta0\Default），再调用 Start-Process -WindowStyle Normal 拉起前台可见窗口。
 */
export async function launchVisibleBrowserOnWindows(
  executablePath: string,
  args: readonly string[],
): Promise<number | null> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WMC_LOGIN_BROWSER_EXE: executablePath,
    WMC_LOGIN_BROWSER_ARGS_STR: formatWindowsArgumentList(args),
  };

  const script = buildWindowsLaunchScript();

  return await new Promise<number | null>((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
      { env, timeout: WINDOWS_LAUNCH_TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) => {
        if (error !== null) {
          const detail = stderr.trim() || error.message;
          reject(
            new SubagentError(`启动原生登录浏览器失败: ${detail}`),
          );
          return;
        }

        const outcome = parseWindowsBrowserLaunchOutput(stdout);
        if (
          outcome.status === 'non_interactive_desktop' &&
          !isInteractiveWindowsDesktop(outcome.desktop)
        ) {
          reject(
            new SubagentError(formatNonInteractiveDesktopError(outcome.desktop)),
          );
          return;
        }

        resolve(outcome.status === 'launched' ? outcome.pid : null);
      },
    );
  });
}
