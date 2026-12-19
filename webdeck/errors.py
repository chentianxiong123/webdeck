"""统一错误类型：失败必须显式，不静默兜底。"""


class WebDeckError(RuntimeError):
    """所有 webdeck 错误的基类。"""


class ConfigError(WebDeckError):
    """配置缺失/非法。"""


class ProtocolError(WebDeckError):
    """文本块协议解析失败/违反契约。"""


class BrowserError(WebDeckError):
    """浏览器连接/页面操作失败。"""


class SubagentError(WebDeckError):
    """本地小模型调用或输出解析失败。"""


class VerificationError(WebDeckError):
    """验证层核对失败（引文/diff/范围）。"""
