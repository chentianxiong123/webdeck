import asyncio
import json
from types import SimpleNamespace

import pytest

from webdeck.config import AgentConfig
from webdeck.drivers import (
    DshDriver,
    ModelRef,
    extract_last_assistant_text,
    normalize_model,
    probe_handle_contract,
    probe_sdk_contract,
    same_model,
)
from webdeck.dsh_agent import DshClient
from webdeck.errors import SubagentError


def test_normalize_and_same_model():
    m = normalize_model({"provider": "deepseek", "model": "deepseek-v4", "source": "pin"})
    assert m == ModelRef(provider="deepseek", id="deepseek-v4", source="pin")
    assert normalize_model({}) is None
    assert same_model(m, ModelRef(provider="deepseek", id="deepseek-v4", source="default"))
    assert not same_model(m, ModelRef(provider="other", id="deepseek-v4", source="pin"))
    assert same_model(ModelRef("", "x", "default"), ModelRef("", "x", "pin"))


def test_extract_last_assistant_text():
    msgs = [
        {"role": "user", "content": "hi"},
        {"role": "assistant", "content": [{"type": "text", "text": "a"}, {"type": "text", "text": "b"}]},
        {"role": "assistant", "content": "last"},
    ]
    assert extract_last_assistant_text(msgs) == "last"
    assert extract_last_assistant_text([{"role": "assistant", "content": "only"}]) == "only"
    assert extract_last_assistant_text("raw") == "raw"


def test_sdk_contract_probe():
    assert probe_sdk_contract("dsh", SimpleNamespace(DeepSeekHarness=object())) == []
    missing = probe_sdk_contract("dsh", SimpleNamespace())
    assert missing and "DeepSeekHarness" in missing[0]
    ok_handle = SimpleNamespace(run=lambda *a: None, close=lambda: None)
    assert probe_handle_contract("dsh", ok_handle) == []
    bad = probe_handle_contract("dsh", SimpleNamespace(run=None))
    assert bad


def test_dsh_driver_describe_model_pin():
    driver = DshDriver(AgentConfig(mode="dsh", provider="deepseek-official", model="m1"), "/tmp")
    assert driver.describe_model(object()) == ModelRef("deepseek-official", "m1", "pin")
    driver2 = DshDriver(AgentConfig(mode="dsh"), "/tmp")
    assert driver2.describe_model(object()) is None


def test_dsh_client_session_drift_rejected():
    class DriftHarness:
        def run(self, prompt: str, *, session_id: str):
            return SimpleNamespace(
                final_response=json.dumps({"task_id": "t1", "status": "not_found"}),
                finish_reason="completed",
                session_id="some-other-session",
                events=[],
            )

        def close(self) -> None:
            pass

    client = DshClient(AgentConfig(mode="dsh"), "/tmp", harness_factory=lambda **_: DriftHarness())
    with pytest.raises(SubagentError):
        asyncio.run(client.chat_json("s", "u"))
