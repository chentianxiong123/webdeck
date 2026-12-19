"""统一错误类型 + 稳定错误码契约（移植自 AIweb2mcp core/errors.py + core/driver.py）。"""

from __future__ import annotations

import json


class WebDeckError(RuntimeError):
    """所有 webdeck 错误的基类。"""


class ConfigError(WebDeckError):
    """配置缺失/非法。"""


class ProtocolError(WebDeckError):
    """文本块协议解析失败/违反契约。"""


class BrowserError(WebDeckError):
    """浏览器连接/页面操作失败。"""


class SubagentError(WebDeckError):
    """本地小模型/子代理调用或输出解析失败。"""


class VerificationError(WebDeckError):
    """验证层核对失败（引文/diff/范围）。"""


class SelectorError(WebDeckError):
    """配了选择器却没命中——明确报错，不静默返回空。"""


class LoginExpiredError(WebDeckError):
    """上游登录态失效——明确报错，不静默超时。"""


class SessionLostError(WebDeckError):
    """token 绑定的上游会话已失效——明确报错，不静默丢上下文。"""


class CaptchaError(WebDeckError):
    """检测到安全验证（需人工处理）。"""


class UploadError(WebDeckError):
    """文件上传失败——明确报错，不静默跳过。"""


ERROR_CODE_MAP: dict[type[BaseException], str] = {
    LoginExpiredError: "NOT_LOGGED_IN",
    SessionLostError: "SESSION_LOST",
    CaptchaError: "CAPTCHA",
    SelectorError: "SELECTOR_MISS",
    UploadError: "UPLOAD_FAILED",
    ProtocolError: "PROTOCOL_ERROR",
    BrowserError: "BROWSER_ERROR",
    SubagentError: "SUBAGENT_ERROR",
    VerificationError: "VERIFICATION_FAILED",
    ConfigError: "CONFIG_ERROR",
}


def error_code(exc: BaseException) -> str:
    for etype, code in ERROR_CODE_MAP.items():
        if isinstance(exc, etype):
            return code
    return "INTERNAL_ERROR"


def error_json(code: str, message: str) -> str:
    return json.dumps({"error": code, "message": message}, ensure_ascii=False)
