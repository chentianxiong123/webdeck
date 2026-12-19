import asyncio
import json
from pathlib import Path

from webdeck.chatpage import Turn
from webdeck.config import AppConfig, SchedulerConfig
from webdeck.loop import WebDeckLoop
from webdeck.protocol import ResultItem, Task
from webdeck.state import StateStore


class FakePage:
    def __init__(self, turns: list[Turn] | None = None) -> None:
        self.turns = turns or []
        self.submitted: list[str] = []

    async def wait_for_turn(self, after_key: str | None = None) -> Turn:
        if not self.turns:
            raise RuntimeError("no more turns")
        return self.turns.pop(0)

    async def submit(self, text: str) -> None:
        self.submitted.append(text)


def _job_turn(block: dict, text_prefix: str = "我想让你查一下") -> Turn:
    content = (
        f"好的，{text_prefix}\n\n"
        "```agentjob\n" + json.dumps(block, ensure_ascii=False) + "\n```"
    )
    return Turn(key="assistant:1:abc", text=content)


def test_handle_turn_and_dedupe(tmp_path: Path):
    page = FakePage()
    cfg = AppConfig(
        workspace=tmp_path,
        state_dir=tmp_path / "state",
        scheduler=SchedulerConfig(max_concurrency=1, max_retries=0),
    )
    state = StateStore(cfg.state_dir)
    calls: list[str] = []

    async def execute(task: Task, upstream: dict[str, ResultItem]) -> ResultItem:
        calls.append(task.id)
        return ResultItem(task_id=task.id, status="found", summary="status=found")

    loop = WebDeckLoop(page=page, config=cfg, state=state, execute=execute)
    turn = _job_turn({"id": "r1", "jobs": [{"id": "t1", "type": "collect", "payload": "p"}]})

    first = asyncio.run(loop.handle_turn(turn))
    assert first is not None
    assert "[webdeck-result] id=r1" in first
    assert len(page.submitted) == 1
    assert calls == ["t1"]

    second = asyncio.run(loop.handle_turn(turn))
    assert second is None
    assert len(page.submitted) == 1
    assert calls == ["t1"]
    audit = (cfg.state_dir / "audit.jsonl").read_text(encoding="utf-8")
    assert '"event": "duplicate_skipped"' in audit
    assert '"event": "job_done"' in audit


def test_handle_turn_no_block(tmp_path: Path):
    page = FakePage()
    cfg = AppConfig(workspace=tmp_path, state_dir=tmp_path / "state")
    state = StateStore(cfg.state_dir)

    async def execute(task: Task, upstream: dict[str, ResultItem]) -> ResultItem:
        raise AssertionError("不应执行")

    loop = WebDeckLoop(page=page, config=cfg, state=state, execute=execute)
    assert asyncio.run(loop.handle_turn(Turn(key="k", text="普通回答"))) is None
    assert page.submitted == []


def test_handle_turn_bad_block_logged(tmp_path: Path):
    page = FakePage()
    cfg = AppConfig(workspace=tmp_path, state_dir=tmp_path / "state")
    state = StateStore(cfg.state_dir)

    async def execute(task: Task, upstream: dict[str, ResultItem]) -> ResultItem:
        raise AssertionError("不应执行")

    loop = WebDeckLoop(page=page, config=cfg, state=state, execute=execute)
    bad = Turn(key="k", text="```agentjob\n{bad}\n```")
    assert asyncio.run(loop.handle_turn(bad)) is None
    audit = (cfg.state_dir / "audit.jsonl").read_text(encoding="utf-8")
    assert '"event": "protocol_error"' in audit


def test_run_one_round(tmp_path: Path):
    page = FakePage(
        [_job_turn({"id": "r1", "jobs": [{"id": "t1", "type": "collect"}]})]
    )
    cfg = AppConfig(
        workspace=tmp_path,
        state_dir=tmp_path / "state",
        scheduler=SchedulerConfig(max_concurrency=1, max_retries=0),
    )
    state = StateStore(cfg.state_dir)

    async def execute(task: Task, upstream: dict[str, ResultItem]) -> ResultItem:
        return ResultItem(task_id=task.id, status="found")

    loop = WebDeckLoop(page=page, config=cfg, state=state, execute=execute)
    rounds = asyncio.run(loop.run(max_rounds=1))
    assert rounds == 1
    assert len(page.submitted) == 1
