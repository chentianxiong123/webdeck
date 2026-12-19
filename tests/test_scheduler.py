import asyncio

import pytest

from webdeck.config import SchedulerConfig
from webdeck.errors import ProtocolError
from webdeck.protocol import AgentJob, ResultItem, Task
from webdeck.scheduler import run_job, should_delegate, topo_layers


def test_topo_layers():
    tasks = [
        Task(id="a", type="collect"),
        Task(id="b", type="collect", depends_on=["a"]),
        Task(id="c", type="collect"),
    ]
    layers = topo_layers(tasks)
    assert [t.id for t in layers[0]] == ["a", "c"]
    assert [t.id for t in layers[1]] == ["b"]


def test_topo_cycle_raises():
    tasks = [
        Task(id="a", type="collect", depends_on=["b"]),
        Task(id="b", type="collect", depends_on=["a"]),
    ]
    with pytest.raises(ProtocolError):
        topo_layers(tasks)


def test_should_delegate():
    assert should_delegate(Task(id="a", type="collect"))
    assert not should_delegate(Task(id="a", type="collect", delegate=False))
    assert not should_delegate(Task(id="a", type="collect", difficulty="hard"))


def test_run_job_paths():
    job = AgentJob(
        id="r1",
        jobs=[
            Task(id="t1", type="collect"),
            Task(id="t2", type="rewrite", difficulty="hard"),
            Task(id="t3", type="collect", depends_on=["t2"]),
            Task(id="t4", type="collect", depends_on=["t1"]),
            Task(id="t5", type="collect", budget={"timeout_s": 0.05}),
            Task(id="t6", type="collect"),
        ],
    )
    seen: list[str] = []

    async def execute(task: Task, upstream: dict[str, ResultItem]) -> ResultItem:
        seen.append(task.id)
        if task.id == "t1":
            return ResultItem(task_id="t1", status="found", summary="ok")
        if task.id == "t4":
            assert "t1" in upstream
            return ResultItem(task_id="t4", status="found", summary="ok")
        if task.id == "t5":
            await asyncio.sleep(1)
        if task.id == "t6":
            raise RuntimeError("boom")
        return ResultItem(task_id=task.id, status="ok")

    cfg = SchedulerConfig(max_concurrency=2, timeout_s=1.0, max_retries=0)
    results = asyncio.run(run_job(job, execute=execute, config=cfg))
    by_id = {r.task_id: r for r in results}
    assert [r.task_id for r in results] == ["t1", "t2", "t3", "t4", "t5", "t6"]
    assert by_id["t2"].status == "deferred"
    assert by_id["t3"].status == "blocked"
    assert by_id["t4"].status == "found"
    assert by_id["t5"].status == "timeout"
    assert by_id["t6"].status == "error"
    assert "boom" in by_id["t6"].summary
    assert "t5" in seen and "t6" in seen


def test_executor_task_id_mismatch_is_error():
    job = AgentJob(id="r1", jobs=[Task(id="t1", type="collect")])

    async def execute(task: Task, upstream: dict[str, ResultItem]) -> ResultItem:
        return ResultItem(task_id="wrong", status="found")

    cfg = SchedulerConfig(max_concurrency=1, max_retries=0)
    results = asyncio.run(run_job(job, execute=execute, config=cfg))
    assert results[0].status == "error"
    assert "task_id" in results[0].summary


def test_concurrency_limit():
    job = AgentJob(
        id="r1",
        jobs=[Task(id=f"t{i}", type="collect") for i in range(4)],
    )
    active = 0
    peak = 0

    async def execute(task: Task, upstream: dict[str, ResultItem]) -> ResultItem:
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.02)
        active -= 1
        return ResultItem(task_id=task.id, status="found")

    cfg = SchedulerConfig(max_concurrency=2, max_retries=0)
    asyncio.run(run_job(job, execute=execute, config=cfg))
    assert peak <= 2
