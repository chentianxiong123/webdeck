"""无智力调度器：拓扑分层、扇出、超时、失败占位、按 task_id 归位。"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from graphlib import CycleError, TopologicalSorter

from .config import SchedulerConfig
from .errors import ProtocolError
from .protocol import AgentJob, Difficulty, ResultItem, Task

TaskExecutor = Callable[[Task, dict[str, ResultItem]], Awaitable[ResultItem]]

# 下游可继续消费的状态（有事实/已完成）
OK_STATUSES = {"found", "not_found", "ok"}


def topo_layers(tasks: list[Task]) -> list[list[Task]]:
    """按 depends_on 拓扑分层：层内并行，层间顺序。"""
    by_id = {t.id: t for t in tasks}
    if len(by_id) != len(tasks):
        raise ProtocolError("任务 id 重复")
    graph = {t.id: set(t.depends_on) for t in tasks}
    sorter: TopologicalSorter[str] = TopologicalSorter(graph)
    try:
        sorter.prepare()
    except CycleError as exc:
        raise ProtocolError("任务依赖存在环") from exc
    layers: list[list[Task]] = []
    while sorter.is_active():
        ready = list(sorter.get_ready())
        if not ready:
            raise ProtocolError("任务依赖存在环")
        layers.append([by_id[i] for i in ready])
        sorter.done(*ready)
    return layers


def should_delegate(task: Task) -> bool:
    """下放判据（结构阀门）：delegate=false 或 hard 由大脑自己做。"""
    return bool(task.delegate) and task.difficulty != Difficulty.hard


async def run_job(job: AgentJob, *, execute: TaskExecutor, config: SchedulerConfig) -> list[ResultItem]:
    layers = topo_layers(job.jobs)
    results: dict[str, ResultItem] = {}
    sem = asyncio.Semaphore(config.max_concurrency)

    async def run_one(task: Task, upstream: dict[str, ResultItem]) -> ResultItem:
        timeout_s = task.budget.timeout_s if task.budget.timeout_s is not None else config.timeout_s
        retries = task.budget.max_retries if task.budget.max_retries is not None else config.max_retries
        last_exc: BaseException | None = None
        async with sem:
            for _attempt in range(retries + 1):
                try:
                    item = await asyncio.wait_for(execute(task, upstream), timeout=timeout_s)
                except asyncio.TimeoutError as exc:
                    last_exc = exc
                except Exception as exc:  # noqa: BLE001 - 失败占位，不整批重跑
                    last_exc = exc
                else:
                    if item.task_id != task.id:
                        return ResultItem(
                            task_id=task.id,
                            status="error",
                            summary=f"执行器返回的 task_id 不匹配: {item.task_id}",
                        )
                    return item
        status = "timeout" if isinstance(last_exc, asyncio.TimeoutError) else "error"
        detail = str(last_exc)[:500] if last_exc else "未知错误"
        return ResultItem(task_id=task.id, status=status, summary=detail)

    for layer in layers:
        runnable: list[tuple[Task, dict[str, ResultItem]]] = []
        for task in layer:
            if not should_delegate(task):
                results[task.id] = ResultItem(
                    task_id=task.id,
                    status="deferred",
                    summary="delegate=false 或 difficulty=hard，留给大脑自行处理",
                )
                continue
            missing = [d for d in task.depends_on if results[d].status not in OK_STATUSES]
            if missing:
                results[task.id] = ResultItem(
                    task_id=task.id,
                    status="blocked",
                    summary=f"依赖未完成: {', '.join(missing)}",
                )
                continue
            upstream = {d: results[d] for d in task.depends_on}
            runnable.append((task, upstream))
        if runnable:
            items = await asyncio.gather(*(run_one(t, u) for t, u in runnable))
            for item in items:
                results[item.task_id] = item

    return [results[t.id] for t in job.jobs]
