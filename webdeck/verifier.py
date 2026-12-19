"""验证层：不信模型自报，逐字引文 / 路径安全 / diff apply 校验。"""

from __future__ import annotations

import subprocess
from pathlib import Path

from .errors import VerificationError
from .protocol import CollectResult, Quote, RewriteResult


def _safe_path(workspace: Path, rel: str) -> Path:
    root = workspace.resolve()
    candidate = (root / rel).resolve()
    if candidate != root and root not in candidate.parents:
        raise VerificationError(f"路径越出 workspace: {rel}")
    return candidate


def parse_loc(loc: str) -> tuple[str, int | None]:
    """解析 "path:line"；路径本身含冒号时从最后一个冒号拆。"""
    path, sep, line_s = loc.rpartition(":")
    if sep and line_s.isdigit():
        return path, int(line_s)
    return loc, None


def verify_collect_result(result: CollectResult, workspace: Path) -> CollectResult:
    """核对引文逐字存在；位置由程序从匹配处重新计算。"""
    if result.status != "found":
        return result
    if not result.found:
        raise VerificationError("status=found 但 found=false")
    if not result.quotes:
        raise VerificationError("found=true 但未提供引文")
    verified: list[Quote] = []
    for quote in result.quotes:
        rel, _line = parse_loc(quote.loc)
        if not quote.text:
            raise VerificationError(f"空引文: {quote.loc}")
        path = _safe_path(workspace, rel)
        if not path.is_file():
            raise VerificationError(f"引文文件不存在: {rel}")
        content = path.read_text(encoding="utf-8", errors="replace")
        idx = content.find(quote.text)
        if idx < 0:
            raise VerificationError(f"引文未逐字出现: {quote.loc}")
        actual_line = content[:idx].count("\n") + 1
        verified.append(Quote(loc=f"{rel}:{actual_line}", text=quote.text))
    return result.model_copy(update={"quotes": verified})


def _extract_diff_paths(diff: str) -> list[str]:
    paths: list[str] = []
    seen: set[str] = set()
    for line in diff.splitlines():
        if line.startswith("+++ ") or line.startswith("--- "):
            raw = line[4:].strip()
            if raw.startswith('"') and raw.endswith('"'):
                raw = raw[1:-1]
            if raw == "/dev/null":
                continue
            if raw.startswith("a/") or raw.startswith("b/"):
                raw = raw[2:]
            if raw not in seen:
                seen.add(raw)
                paths.append(raw)
    return paths


def verify_rewrite_result(result: RewriteResult, workspace: Path) -> RewriteResult:
    """核对改写：路径不越界，diff 能在 workspace 上通过 git apply --check。"""
    if result.status != "ok" or not result.applied:
        return result
    if not result.diff.strip():
        raise VerificationError("applied=true 但 diff 为空")
    paths = _extract_diff_paths(result.diff)
    if not paths:
        raise VerificationError("diff 没有文件头")
    for rel in paths:
        _safe_path(workspace, rel)
    proc = subprocess.run(
        ["git", "-C", str(workspace), "apply", "--check", "--whitespace=nowarn", "-"],
        input=result.diff,
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise VerificationError(f"diff 无法应用: {proc.stderr.strip()[:300]}")
    return result
