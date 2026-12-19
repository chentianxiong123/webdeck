"""幂等去重状态与审计日志（JSON / JSONL 落盘）。"""

from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path
from typing import Any


def block_key(turn_key: str, canonical_block: str) -> str:
    """去重键：助手消息身份 + 任务块内容哈希。"""
    h = hashlib.sha256(f"{turn_key}\n{canonical_block}".encode("utf-8")).hexdigest()
    return h[:24]


class StateStore:
    def __init__(self, state_dir: Path, *, now=time.time) -> None:
        self.dir = Path(state_dir)
        self._now = now
        self._claims_path = self.dir / "claims.json"
        self._audit_path = self.dir / "audit.jsonl"
        self._claims: dict[str, dict[str, Any]] = self._load_claims()

    def _load_claims(self) -> dict[str, dict[str, Any]]:
        try:
            data = json.loads(self._claims_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        except (json.JSONDecodeError, OSError):
            return {}
        if not isinstance(data, dict):
            return {}
        return {str(k): dict(v) for k, v in data.items() if isinstance(v, dict)}

    def _save_claims(self) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        tmp = self._claims_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._claims, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self._claims_path)

    def try_claim(self, key: str, meta: dict[str, Any] | None = None) -> bool:
        """原子式认领一个任务块；已认领返回 False（刷新/重启/重复扫描都不重复执行）。"""
        if key in self._claims:
            return False
        self._claims[key] = {"ts": self._now(), **(meta or {})}
        self._save_claims()
        return True

    def claimed(self, key: str) -> bool:
        return key in self._claims

    def audit(self, event: str, **fields: Any) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        rec = {"ts": self._now(), "event": event, **fields}
        with self._audit_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False, default=str) + "\n")
