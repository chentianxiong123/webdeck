"""DeepSeek Harness Python SDK 适配器（通过统一 Driver 接口，参考 agentlink SDK 驱动方法）。

- 每个任务新 session_id（不 resume、无记忆），用完即弃；harness 进程复用。
- SDK 契约探针 + 显式 dsh_home/cwd/profile/provider/model；缺依赖/缺 home 明确报错。
- finish_reason 必须 completed；session_id 若返回且漂移则报错（同 agentlink "禁止会话漂移" 断言）。
- 同步 SDK 调用丢线程执行 + 锁串行保护单个 harness 进程。
"""

from __future__ import annotations

import asyncio
import uuid
from pathlib import Path
from typing import Any

from .config import AgentConfig
from .drivers import DshDriver, extract_last_assistant_text
from .errors import SubagentError
from .subagent import parse_model_json


class DshClient:
    def __init__(
        self,
        config: AgentConfig,
        workspace: Path,
        *,
        harness_factory: Any | None = None,
    ) -> None:
        self._driver = DshDriver(config, workspace, harness_factory=harness_factory)
        self._harness: Any | None = None
        self._lock = asyncio.Lock()

    def _run_once(self, prompt: str) -> str:
        if self._harness is None:
            self._harness = self._driver.create()
        session_id = f"webdeck-{uuid.uuid4().hex[:16]}"
        _, result = self._driver.drive(self._harness, prompt, session_id=session_id)
        finish = getattr(result, "finish_reason", None)
        if finish not in (None, "completed"):
            raise SubagentError(
                f"DSH 任务未正常完成（finish_reason={finish}）: "
                f"{str(getattr(result, 'final_response', ''))[:300]}"
            )
        got_session = getattr(result, "session_id", None)
        if got_session and str(got_session) != session_id:
            raise SubagentError(f"DSH 会话 id 漂移：请求 {session_id} 却得到 {got_session}")
        content = str(getattr(result, "final_response", "") or "")
        if not content:
            content = extract_last_assistant_text(getattr(result, "events", []))
        return content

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
            await asyncio.to_thread(self._driver.dispose, harness)
