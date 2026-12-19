import asyncio
import json

import pytest

from webdeck.dsh_agent import DshClient
from webdeck.config import AgentConfig
from webdeck.errors import CaptchaError, LoginExpiredError, SubagentError, error_code
from webdeck.input import _ReentrantLock
from webdeck.observer import extract_answer, normalize
from webdeck.waiting import wait_until


class _Result:
    def __init__(
        self,
        final_response: str,
        finish_reason: str = "completed",
        session_id: str | None = None,
    ) -> None:
        self.final_response = final_response
        self.finish_reason = finish_reason
        self.session_id = session_id


class FakeHarness:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.closed = False

    def run(self, prompt: str, *, session_id: str) -> _Result:
        self.calls.append((session_id, prompt))
        return _Result(json.dumps({"task_id": "t1", "status": "not_found"}), session_id=session_id)

    def close(self) -> None:
        self.closed = True


def test_dsh_client_uses_fresh_session_and_parses_json():
    harness = FakeHarness()
    seen_kwargs: dict = {}

    def factory(**kwargs):
        seen_kwargs.update(kwargs)
        return harness

    cfg = AgentConfig(mode="dsh", profile="sdk-minimal", model="m")
    client = DshClient(cfg, "/tmp", harness_factory=factory)

    async def run() -> None:
        r1 = await client.chat_json("SYS", "USER1")
        r2 = await client.chat_json("SYS", "USER2")
        await client.aclose()
        assert r1["task_id"] == "t1"
        assert r2["task_id"] == "t1"
        assert seen_kwargs["cwd"] == "/tmp"
        assert harness.calls[0][0] != harness.calls[1][0]  # 每次新 session = 无记忆
        assert "SYS" in harness.calls[0][1] and "USER1" in harness.calls[0][1]
        assert harness.closed

    asyncio.run(run())


def test_dsh_client_error_finish_reason():
    class BadHarness(FakeHarness):
        def run(self, prompt: str, *, session_id: str) -> _Result:
            return _Result("boom", finish_reason="error", session_id=session_id)

    client = DshClient(AgentConfig(mode="dsh"), "/tmp", harness_factory=lambda **_: BadHarness())
    with pytest.raises(SubagentError):
        asyncio.run(client.chat_json("s", "u"))


def test_error_code_contract():
    assert error_code(LoginExpiredError("x")) == "NOT_LOGGED_IN"
    assert error_code(CaptchaError("x")) == "CAPTCHA"
    assert error_code(ValueError("x")) == "INTERNAL_ERROR"


def test_observer_normalize_and_extract():
    assert normalize("hello\n\tworld ( )") == "hello world"
    text = "问题内容 这是回答内容"
    assert extract_answer(text, "问题内容", 100) == "这是回答内容"


def test_wait_until_event_driven():
    async def run() -> None:
        n = 0

        async def pred() -> bool:
            nonlocal n
            n += 1
            return n >= 3

        await wait_until(pred, timeout=1.0, stage="test", poll_delay=0.001)
        with pytest.raises(TimeoutError):
            await wait_until(lambda: _never(), timeout=0.01, stage="timeout-test", poll_delay=0.001)

    asyncio.run(run())


async def _never() -> bool:
    return False


def test_reentrant_lock_nested():
    async def run() -> None:
        lock = _ReentrantLock()
        async with lock:
            async with lock:
                pass

    asyncio.run(run())


def test_load_platform_profile_fields(tmp_path):
    import json

    from webdeck.config import load_config

    data = {
        "deepseek": {
            "input_selector": "textarea",
            "answer_selector": "[class*=\"answer\"]",
            "generating_selector": "",
            "answer_max_len": 4000,
            "exclude_selectors": ["[class*=\"suggest\"]"],
        }
    }
    (tmp_path / "platforms_data.json").write_text(json.dumps(data), encoding="utf-8")
    (tmp_path / "config.toml").write_text(
        '[browser]\nplatforms_data_path = "platforms_data.json"\n'
        'platform_key = "deepseek"\ninput_selector = "textarea, div"\n',
        encoding="utf-8",
    )
    cfg = load_config(tmp_path / "config.toml")
    assert cfg.browser.assistant_selector == "[class*=\"answer\"]"
    assert cfg.browser.exclude_selectors == ["[class*=\"suggest\"]"]
    # 显式配置优先
    assert cfg.browser.input_selector == "textarea, div"
