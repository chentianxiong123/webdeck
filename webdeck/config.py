"""配置模型与加载（TOML）。"""

from __future__ import annotations

import tomllib
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .errors import ConfigError


class BrowserConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cdp_url: str = "http://127.0.0.1:9222"
    page_url_contains: str = ""
    assistant_selector: str = ""
    generating_selector: str = ""
    input_selector: str = ""
    send_selector: str = ""
    poll_interval_s: float = Field(default=0.25, gt=0)
    stable_rounds: int = Field(default=3, ge=1)
    turn_timeout_s: float = Field(default=180.0, gt=0)


class ModelConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_url: str = "http://127.0.0.1:8080/v1"
    model: str = ""
    api_key: str = ""
    timeout_s: float = Field(default=60.0, gt=0)
    temperature: float = 0.0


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

    try:
        cfg = AppConfig.model_validate(raw)
    except ValidationError as exc:
        raise ConfigError(f"配置非法: {exc}") from exc

    cfg.workspace = (base_dir / cfg.workspace).resolve()
    cfg.state_dir = (base_dir / cfg.state_dir).resolve()
    return cfg
