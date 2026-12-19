"""webdeck CLI。"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

from . import __version__
from .browser import CdpSession
from .chatpage import PlaywrightChatPage
from .config import AppConfig, load_config
from .dsh_agent import DshClient
from .errors import WebDeckError
from .loop import WebDeckLoop
from .protocol import parse_agentjob
from .state import StateStore
from .subagent import LocalModelClient, SubagentRunner


def make_client(cfg: AppConfig) -> LocalModelClient | DshClient:
    if cfg.agent.mode == "dsh":
        return DshClient(cfg.agent, cfg.workspace)
    return LocalModelClient(cfg.model)


def _cmd_doctor(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    problems: list[str] = []
    if not cfg.workspace.is_dir():
        problems.append(f"workspace 不存在: {cfg.workspace}")
    if cfg.agent.mode == "openai" and not cfg.model.model:
        problems.append("model.model 未配置")
    if cfg.agent.mode == "dsh" and not cfg.agent.dsh_home:
        import os

        if not os.environ.get("DSH_HOME"):
            problems.append("agent.dsh_home 未配置（或设置环境变量 DSH_HOME）")
    for name in ("assistant_selector", "input_selector", "send_selector"):
        if not getattr(cfg.browser, name):
            problems.append(f"browser.{name} 未配置")
    print(json.dumps(cfg.model_dump(mode="json"), ensure_ascii=False, indent=2))
    if problems:
        print("配置待补:", file=sys.stderr)
        for item in problems:
            print(f"- {item}", file=sys.stderr)
    return 0


def _cmd_parse(args: argparse.Namespace) -> int:
    text = Path(args.file).read_text(encoding="utf-8")
    job = parse_agentjob(text, fence_lang=args.fence)
    if job is None:
        print("未找到 agentjob 块", file=sys.stderr)
        return 1
    print(job.model_dump_json(indent=2))
    return 0


async def _run_async(cfg: AppConfig, max_rounds: int | None) -> int:
    state = StateStore(cfg.state_dir)
    client = make_client(cfg)
    cdp = await CdpSession.open(cfg.browser)
    try:
        page = PlaywrightChatPage(cdp.page, cfg.browser)
        loop = WebDeckLoop(
            page=page,
            config=cfg,
            state=state,
            execute=SubagentRunner(client, cfg.workspace).execute,
        )
        rounds = await loop.run(max_rounds=max_rounds)
        print(f"完成 {rounds} 轮回灌")
        return 0
    finally:
        await client.aclose()
        await cdp.close()


def _cmd_run(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    return asyncio.run(_run_async(cfg, args.max_rounds))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="webdeck", description="真网页入口 + web 大模型大脑 + 本地小模型手脚")
    parser.add_argument("--version", action="version", version=f"webdeck {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    p_doctor = sub.add_parser("doctor", help="检查配置")
    p_doctor.add_argument("--config", default="config.toml")
    p_doctor.set_defaults(func=_cmd_doctor)

    p_parse = sub.add_parser("parse", help="从文本文件解析 agentjob 块")
    p_parse.add_argument("file")
    p_parse.add_argument("--fence", default="agentjob")
    p_parse.set_defaults(func=_cmd_parse)

    p_run = sub.add_parser("run", help="连接真实浏览器并运行回环")
    p_run.add_argument("--config", default="config.toml")
    p_run.add_argument("--max-rounds", type=int, default=None)
    p_run.set_defaults(func=_cmd_run)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except WebDeckError as exc:
        print(f"错误: {exc}", file=sys.stderr)
        return 1
