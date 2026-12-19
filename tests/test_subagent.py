import asyncio
import json
from pathlib import Path

import httpx
import pytest

from webdeck.config import ModelConfig
from webdeck.errors import SubagentError, VerificationError
from webdeck.protocol import Task
from webdeck.subagent import LocalModelClient, SubagentRunner


class FakeClient:
    def __init__(self, data: dict) -> None:
        self.data = data

    async def chat_json(self, system: str, user: str, *, max_tokens=None) -> dict:
        return self.data


def test_collect_runner_verifies_quote(tmp_path: Path):
    (tmp_path / "a.txt").write_text("hello\nworld\n", encoding="utf-8")
    data = {
        "task_id": "t1",
        "status": "found",
        "found": True,
        "quotes": [{"loc": "a.txt:1", "text": "world"}],
        "uncertain": False,
    }
    runner = SubagentRunner(FakeClient(data), tmp_path)
    task = Task(id="t1", type="collect", payload="p")
    item = asyncio.run(runner.execute(task, {}))
    assert item.status == "found"
    assert item.evidence[0].loc == "a.txt:2"


def test_collect_bad_quote_raises(tmp_path: Path):
    (tmp_path / "a.txt").write_text("hello\n", encoding="utf-8")
    data = {
        "task_id": "t1",
        "status": "found",
        "found": True,
        "quotes": [{"loc": "a.txt:1", "text": "NOT THERE"}],
        "uncertain": False,
    }
    runner = SubagentRunner(FakeClient(data), tmp_path)
    with pytest.raises(VerificationError):
        asyncio.run(runner.execute(Task(id="t1", type="collect"), {}))


def test_collect_extra_field_rejected(tmp_path: Path):
    data = {"task_id": "t1", "status": "not_found", "found": False, "quotes": [], "uncertain": False, "advice": "do x"}
    runner = SubagentRunner(FakeClient(data), tmp_path)
    with pytest.raises(SubagentError):
        asyncio.run(runner.execute(Task(id="t1", type="collect"), {}))


def test_rewrite_runner(tmp_path: Path):
    (tmp_path / "a.txt").write_text("hi\n", encoding="utf-8")
    diff = "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-hi\n+bye\n"
    data = {"task_id": "t2", "status": "ok", "applied": True, "diff": diff, "unchanged_reason": ""}
    runner = SubagentRunner(FakeClient(data), tmp_path)
    item = asyncio.run(runner.execute(Task(id="t2", type="rewrite"), {}))
    assert item.status == "ok"
    assert item.summary == "applied"
    assert item.artifacts == ["a.txt"]


def test_local_model_client_parses_fenced_json():
    content = "```json\n" + json.dumps({"task_id": "t1", "status": "not_found"}) + "\n```"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})

    cfg = ModelConfig(base_url="http://local/v1", model="m")
    client = LocalModelClient(cfg, transport=httpx.MockTransport(handler))
    try:
        data = asyncio.run(client.chat_json("s", "u"))
    finally:
        asyncio.run(client.aclose())
    assert data["task_id"] == "t1"
