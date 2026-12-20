/** 统一错误类型 + 稳定错误码契约（移植自 AIweb2mcp core/errors.py + core/driver.py）。 */

export class WebDeckError extends Error {
  constructor(message = "") {
    super(message);
    this.name = new.target.name;
  }
}

export class ConfigError extends WebDeckError {}
export class ProtocolError extends WebDeckError {}
export class BrowserError extends WebDeckError {}
export class SubagentError extends WebDeckError {}
export class VerificationError extends WebDeckError {}
export class SelectorError extends WebDeckError {}
export class LoginExpiredError extends WebDeckError {}
export class SessionLostError extends WebDeckError {}
export class CaptchaError extends WebDeckError {}
export class UploadError extends WebDeckError {}
export class DriverError extends WebDeckError {}
export class RateLimitError extends WebDeckError {}

const ERROR_CODE_MAP: Array<[Function, string]> = [
  [LoginExpiredError, "NOT_LOGGED_IN"],
  [SessionLostError, "SESSION_LOST"],
  [CaptchaError, "CAPTCHA"],
  [SelectorError, "SELECTOR_MISS"],
  [UploadError, "UPLOAD_FAILED"],
  [ProtocolError, "PROTOCOL_ERROR"],
  [BrowserError, "BROWSER_ERROR"],
  [SubagentError, "SUBAGENT_ERROR"],
  [VerificationError, "VERIFICATION_FAILED"],
  [ConfigError, "CONFIG_ERROR"],
  [DriverError, "DRIVER_ERROR"],
  [RateLimitError, "RATE_LIMIT"],
];

export function errorCode(exc: unknown): string {
  for (const [Ctor, code] of ERROR_CODE_MAP) {
    if (exc instanceof (Ctor as new (...args: any[]) => unknown)) return code;
  }
  return "INTERNAL_ERROR";
}

export function errorJson(code: string, message: string): string {
  return JSON.stringify({ error: code, message });
}
