"""统一 agent SDK 驱动抽象（参考 agentlink archive/old/src/drivers + drivers/index.js）。

来源文档：
- agentlink/archive/old/docs/EXPERIENCE-sdk-drive.md（Pi SDK 四步驱动）
- agentlink/archive/old/docs/DECISION-official-sdk-integration.md（官方 SDK 是唯一稳定路径）
- agentlink/archive/old/docs/DECISION-model-signal.md（模型来源归一化 pin > inherited > default）
- agentlink/archive/old/docs/DECISION-runtime-isolation.md（配置隔离，不碰用户真配置）
- agentlink/archive/old/src/driver-contracts.js（SDK 契约探针）

Driver 接口：
  name / probe() / create() / drive(session, text) / describe_model(session) / dispose(session)
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from .config import AgentConfig
from .errors import SubagentError


@dataclass(frozen=True)
class ModelRef:
    provider: str
    id: str
    source: str  # pin | inherited | default


def normalize_model(raw: dict[str, Any] | None) -> ModelRef | None:
    """归一化模型标识（移植自 agentlink drivers/index.js normalizeModel）。"""
    if not raw:
        return None
    mid = raw.get("id") or raw.get("model") or raw.get("modelId") or ""
    if not mid:
        return None
    return ModelRef(
        provider=str(raw.get("provider") or ""),
        id=str(mid),
        source=str(raw.get("source") or "default"),
    )


def same_model(a: ModelRef | None, b: ModelRef | None) -> bool:
    if not a or not b:
        return False
    if a.id != b.id:
        return False
    if a.provider and b.provider:
        return a.provider == b.provider
    return True


def extract_last_assistant_text(messages: Any) -> str:
    """从消息/事件数组里取最后一条 assistant 文本（移植自 agentlink index.js）。"""
    if not isinstance(messages, list):
        return str(messages or "")
    for m in reversed(messages):
        if not isinstance(m, dict) or m.get("role") != "assistant":
            continue
        content = m.get("content")
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            texts = [
                str(b.get("text"))
                for b in content
                if isinstance(b, dict) and (b.get("type") == "text" or "text" in b) and b.get("text")
            ]
            if texts:
                return "\n".join(texts)
    return ""


# SDK 契约（参考 agentlink driver-contracts.js）：缺导出就明确报错，不等到跑一半崩。
DRIVER_CONTRACTS: dict[str, dict[str, Any]] = {
    "dsh": {
        "pkg": "deepseek-harness-sdk",
        "exports": ["DeepSeekHarness"],
        "members": {"harness": ["run", "close"]},
    },
}


def probe_sdk_contract(name: str, mod: Any) -> list[str]:
    contract = DRIVER_CONTRACTS.get(name)
    if not contract:
        return [f"未知驱动 {name}"]
    return [
        f"{contract['pkg']} 缺少导出 {symbol}"
        for symbol in contract["exports"]
        if getattr(mod, symbol, None) is None
    ]


def probe_handle_contract(name: str, handle: Any) -> list[str]:
    contract = DRIVER_CONTRACTS.get(name)
    if not contract:
        return [f"未知驱动 {name}"]
    missing: list[str] = []
    for key, methods in (contract.get("members") or {}).items():
        target = handle if key == "harness" else getattr(handle, key, None)
        for method in methods:
            if not callable(getattr(target, method, None)):
                missing.append(f"{contract['pkg']} 句柄缺少方法 {key}.{method}")
    return missing


class AgentDriver(Protocol):
    name: str

    def probe(self) -> list[str]: ...

    def create(self) -> Any: ...

    def drive(self, session: Any, text: str, *, session_id: str | None = None) -> tuple[str, Any]: ...

    def describe_model(self, session: Any) -> ModelRef | None: ...

    def dispose(self, session: Any) -> None: ...


class DshDriver:
    """DeepSeek Harness Python SDK 驱动（对应 agentlink archive/old/src/drivers/dsh.js）。"""

    name = "dsh"

    def __init__(
        self,
        config: AgentConfig,
        workspace: Path,
        *,
        harness_factory: Any | None = None,
    ) -> None:
        self._config = config
        self._workspace = Path(workspace)
        self._harness_factory = harness_factory

    def _load_module(self) -> Any:
        try:
            import deepseek_harness  # type: ignore[import-not-found]
        except ImportError as exc:
            raise SubagentError(
                "agent.mode=dsh 需要安装 deepseek-harness-sdk（pip install deepseek-harness-sdk）"
            ) from exc
        missing = probe_sdk_contract("dsh", deepseek_harness)
        if missing:
            raise SubagentError("SDK API 契约破裂！" + "; ".join(missing))
        return deepseek_harness

    def probe(self) -> list[str]:
        try:
            self._load_module()
        except SubagentError as exc:
            return [str(exc)]
        if not (self._config.dsh_home or os.environ.get("DSH_HOME")):
            return ["agent.dsh_home 未配置（或设置环境变量 DSH_HOME）"]
        return []

    def create(self) -> Any:
        cfg = self._config
        if self._harness_factory is not None:
            harness = self._harness_factory(cwd=str(self._workspace))
        else:
            mod = self._load_module()
            if not (cfg.dsh_home or os.environ.get("DSH_HOME")):
                raise SubagentError("DSH 必须显式指定 dsh_home（或设置 DSH_HOME），不发现 ~/.dsh")
            kwargs: dict[str, Any] = {
                "dsh_home": cfg.dsh_home or None,
                "profile": cfg.profile,
                "provider": cfg.provider,
                "cwd": str(self._workspace),
            }
            if cfg.model:
                kwargs["model"] = cfg.model
            if cfg.max_tokens is not None:
                kwargs["max_tokens"] = cfg.max_tokens
            if cfg.request_timeout_s is not None:
                kwargs["request_timeout_seconds"] = cfg.request_timeout_s
            if cfg.base_url:
                kwargs["base_url"] = cfg.base_url
            if cfg.api_key:
                kwargs["api_key"] = cfg.api_key
            harness = mod.DeepSeekHarness(**kwargs)
        missing = probe_handle_contract("dsh", harness)
        if missing:
            raise SubagentError("SDK API 契约破裂！" + "; ".join(missing))
        return harness

    def drive(
        self, session: Any, text: str, *, session_id: str | None = None
    ) -> tuple[str, Any]:
        try:
            if session_id is None:
                result = session.run(text)
            else:
                result = session.run(text, session_id=session_id)
        except Exception as exc:  # noqa: BLE001 - SDK 错误统一转 SubagentError
            raise SubagentError(f"DSH 运行失败: {exc}") from exc
        response = str(getattr(result, "final_response", "") or "")
        if not response:
            response = extract_last_assistant_text(getattr(result, "events", []))
        return response, result

    def describe_model(self, session: Any) -> ModelRef | None:
        cfg = self._config
        if cfg.model:
            return ModelRef(provider=cfg.provider, id=cfg.model, source="pin")
        return None

    def dispose(self, session: Any) -> None:
        close = getattr(session, "close", None)
        if callable(close):
            close()
