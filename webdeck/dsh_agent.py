"""DeepSeek Harness Python SDK 适配器（参考 ref-project/agent/deepseek-harness/python/sdk）。

与 LocalModelClient 同一个 `chat_json(system, user)` 接口，可直接替换给 SubagentRunner：
- 每个任务用**新 session_id**（不 resume、无记忆），用完即弃。
- profile/provider/model/dsh_home 全部显式配置；缺依赖/缺 home 明确报错，不静默回退。
- 同步 SDK 调用丢到线程里执行（asyncio.to_thread），并用锁串行保护单个 harness 进程。
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .config import AgentConfig
from .errors import SubagentError
from .subagent import parse_model_json


class DshClient:
    def __init__(
        self,
        config: AgentConfig,
        workspace: Path,
        *,
        harness_factory: Callable[..., Any] | None = None,
    ) -> None:
        self._config = config
        self._workspace = Path(workspace)
        self._harness_factory = harness_factory
        self._harness: Any | None = None
        self._lock = asyncio.Lock()

    def _make_harness(self) -> Any:
        cfg = self._config
        if self._harness_factory is not None:
            return self._harness_factory(cwd=str(self._workspace))
        try:
            from deepseek_harness import DeepSeekHarness  # type: ignore[import-not-found]
        except ImportError as exc:
            raise SubagentError(
                "agent.mode=dsh 需要安装 deepseek-harness-sdk（pip install deepseek-harness-sdk）"
            ) from exc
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
        return DeepSeekHarness(**kwargs)

    def _run_once(self, prompt: str) -> str:
        if self._harness is None:
            self._harness = self._make_harness()
        session_id = f"webdeck-{uuid.uuid4().hex[:16]}"
        try:
            result = self._harness.run(prompt, session_id=session_id)
        except Exception as exc:  # noqa: BLE001 - SDK 错误统一转 SubagentError
            raise SubagentError(f"DSH 运行失败: {exc}") from exc
        finish = getattr(result, "finish_reason", None)
        if finish not in (None, "completed"):
            text = getattr(result, "final_response", "")
            raise SubagentError(f"DSH 任务未正常完成（finish_reason={finish}）: {str(text)[:300]}")
        return str(getattr(result, "final_response", ""))

    async def chat_json(
        self,
        system: str,
        user: str,
        *,
        max_tokens: int | None = None,
    ) -> dict[str, Any]:
        prompt = f"{system}\n\n{user}\n\n只输出一个 JSON 对象，不要 markdown 代码块，不要解释。"
        async with self._lock:
            content = await asyncio.to_thread(self._run_once, prompt)
        return parse_model_json(content)

    async def aclose(self) -> None:
        if self._harness is not None:
            harness = self._harness
            self._harness = None
            await asyncio.to_thread(harness.close)
