"""配置模型与加载（TOML）。"""

from __future__ import annotations

import tomllib
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .errors import ConfigError


class BrowserConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cdp_url: str = "http://127.0.0.1:9222"
    page_url_contains: str = ""
    # 可选：直接复用 AIweb2mcp 的 platforms_data.json 里某个平台的选择器
    platforms_data_path: str = ""
    platform_key: str = ""

    # 选择器（字段名对齐 AIweb2mcp Provider，旧平台选择器可直接搬过来）
    message_list_selector: str = ""
    assistant_selector: str = ""
    user_message_selector: str = ""
    exclude_selectors: list[str] = Field(default_factory=list)
    generating_selector: str = ""
    done_text: str = ""
    answer_max_len: int = Field(default=4000, ge=1)
    ready_selector: str = ""

    # 登录态判定
    logged_in_selector: str = ""
    logged_out_selector: str = ""
    login_url_contains: str = ""

    # 输入/发送
    input_selector: str = ""
    send_selector: str = ""

    # 完成判定/轮询
    poll_interval_s: float = Field(default=0.25, gt=0)
    stable_rounds: int = Field(default=3, ge=1)
    fallback_stable_rounds: int = Field(default=6, ge=1)
    turn_timeout_s: float = Field(default=180.0, gt=0)
    captcha_wait_s: float = Field(default=60.0, ge=0)

    # 拟人打字（对齐 AIweb2mcp get_typing）
    typing_max_len: int = Field(default=15, ge=4, le=200)
    typing_delay_min_ms: int = Field(default=45, ge=5, le=2000)
    typing_delay_max_ms: int = Field(default=180, ge=5, le=5000)


class ModelConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_url: str = "http://127.0.0.1:8080/v1"
    model: str = ""
    api_key: str = ""
    timeout_s: float = Field(default=60.0, gt=0)
    temperature: float = 0.0


class AgentConfig(BaseModel):
    """本地子代理运行方式：openai=直接调本地模型；dsh=DeepSeek Harness Python SDK。"""

    model_config = ConfigDict(extra="forbid")

    mode: Literal["openai", "dsh"] = "openai"
    dsh_home: str = ""
    profile: str = "sdk-minimal"
    provider: str = "deepseek-official"
    model: str = ""
    max_tokens: int | None = Field(default=None, ge=1)
    request_timeout_s: float | None = Field(default=None, gt=0)
    base_url: str = ""
    api_key: str = ""


class SchedulerConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    max_concurrency: int = Field(default=2, ge=1)
    max_rounds: int = Field(default=2, ge=1)
    timeout_s: float = Field(default=60.0, gt=0)
    max_retries: int = Field(default=1, ge=0, le=3)


class AppConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    workspace: Path = Path(".")
    state_dir: Path = Path("state")
    fence_job: str = "agentjob"
    fence_result: str = "agentresult"
    browser: BrowserConfig = BrowserConfig()
    model: ModelConfig = ModelConfig()
    agent: AgentConfig = AgentConfig()
    scheduler: SchedulerConfig = SchedulerConfig()


def load_config(path: str | Path | None = None) -> AppConfig:
    """加载 TOML 配置；相对路径相对配置文件所在目录解析。"""
    base_dir = Path.cwd()
    raw: dict = {}
    if path is not None:
        cfg_path = Path(path)
        if not cfg_path.is_file():
            raise ConfigError(f"配置文件不存在: {cfg_path}")
        base_dir = cfg_path.resolve().parent
        try:
            raw = tomllib.loads(cfg_path.read_text(encoding="utf-8"))
        except (tomllib.TOMLDecodeError, OSError) as exc:
            raise ConfigError(f"配置文件读取失败: {exc}") from exc

    browser_raw = raw.get("browser") if isinstance(raw, dict) else None
    if isinstance(browser_raw, dict) and browser_raw.get("platform_key"):
        data_path = str(browser_raw.get("platforms_data_path") or "")
        if not data_path:
            raise ConfigError("browser.platform_key 需要同时配置 browser.platforms_data_path")
        p = Path(data_path)
        if not p.is_absolute():
            p = base_dir / p
        from .profiles import load_platform_browser_fields

        fields = load_platform_browser_fields(p, str(browser_raw["platform_key"]))
        merged = dict(fields)
        merged.update(browser_raw)  # 显式配置优先于旧平台配置
        raw = {**raw, "browser": merged}

    try:
        cfg = AppConfig.model_validate(raw)
    except ValidationError as exc:
        raise ConfigError(f"配置非法: {exc}") from exc

    cfg.workspace = (base_dir / cfg.workspace).resolve()
    cfg.state_dir = (base_dir / cfg.state_dir).resolve()
    return cfg
