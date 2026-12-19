"""网页回环状态机：扫块 → 认领去重 → 调度执行 → 回灌。"""

from __future__ import annotations

from .chatpage import ChatPage, Turn
from .config import AppConfig
from .errors import ProtocolError
from .protocol import AgentJob, parse_agentjob, render_result_message
from .scheduler import TaskExecutor, run_job
from .state import StateStore, block_key


class WebDeckLoop:
    def __init__(
        self,
        *,
        page: ChatPage,
        config: AppConfig,
        state: StateStore,
        execute: TaskExecutor,
    ) -> None:
        self._page = page
        self._config = config
        self._state = state
        self._execute = execute

    async def handle_turn(self, turn: Turn) -> str | None:
        try:
            job = parse_agentjob(turn.text, fence_lang=self._config.fence_job)
        except ProtocolError as exc:
            self._state.audit("protocol_error", turn_key=turn.key, error=str(exc))
            return None
        if job is None:
            return None

        key = block_key(turn.key, job.model_dump_json())
        if not self._state.try_claim(key, {"round_id": job.id, "turn_key": turn.key}):
            self._state.audit("duplicate_skipped", turn_key=turn.key, round_id=job.id)
            return None

        self._state.audit("job_claimed", key=key, round_id=job.id)
        try:
            results = await run_job(job, execute=self._execute, config=self._config.scheduler)
            message = render_result_message(
                job.id, results, fence_lang=self._config.fence_result
            )
            await self._page.submit(message)
        except Exception as exc:
            self._state.audit("job_failed", key=key, round_id=job.id, error=str(exc))
            raise
        self._state.audit("job_done", key=key, round_id=job.id)
        return message

    async def run(self, *, max_rounds: int | None = None) -> int:
        limit = max_rounds if max_rounds is not None else self._config.scheduler.max_rounds
        rounds = 0
        last_key: str | None = None
        while rounds < limit:
            turn = await self._page.wait_for_turn(after_key=last_key)
            last_key = turn.key
            if await self.handle_turn(turn) is not None:
                rounds += 1
        return rounds
