"""复用 AIweb2mcp 平台配置：从旧 platforms_data.json 读取一个平台的选择器字段。"""

from __future__ import annotations

import json
from pathlib import Path

from .errors import ConfigError

# 旧 Provider 字段 → webdeck BrowserConfig 字段
_FIELD_MAP = {
    "input_selector": "input_selector",
    "send_selector": "send_selector",
    "message_list_selector": "message_list_selector",
    "answer_selector": "assistant_selector",
    "user_message_selector": "user_message_selector",
    "exclude_selectors": "exclude_selectors",
    "generating_selector": "generating_selector",
    "done_text": "done_text",
    "answer_max_len": "answer_max_len",
    "fallback_stable_rounds": "fallback_stable_rounds",
    "ready_selector": "ready_selector",
    "logged_in_selector": "logged_in_selector",
    "logged_out_selector": "logged_out_selector",
}


def load_platform_browser_fields(path: Path, key: str) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ConfigError(f"平台配置读取失败 {path}: {exc}") from exc
    if not isinstance(data, dict) or key not in data:
        raise ConfigError(f"平台配置里没有 key={key!r}: {path}")
    provider = data[key]
    if not isinstance(provider, dict):
        raise ConfigError(f"平台配置 {key!r} 不是对象")
    out: dict = {}
    for old, new in _FIELD_MAP.items():
        value = provider.get(old)
        if value not in (None, "", []):
            out[new] = value
    return out
