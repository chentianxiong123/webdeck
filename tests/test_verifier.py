from pathlib import Path

import pytest

from webdeck.errors import VerificationError
from webdeck.protocol import CollectResult, Quote, RewriteResult
from webdeck.verifier import verify_collect_result, verify_rewrite_result


def test_collect_quote_verified_and_line_recomputed(tmp_path: Path):
    (tmp_path / "a.txt").write_text("hello\nworld\n", encoding="utf-8")
    result = CollectResult(
        task_id="t1",
        status="found",
        found=True,
        quotes=[Quote(loc="a.txt:1", text="world")],
    )
    verified = verify_collect_result(result, tmp_path)
    assert verified.quotes[0].loc == "a.txt:2"


def test_collect_quote_must_exist_verbatim(tmp_path: Path):
    (tmp_path / "a.txt").write_text("hello world\n", encoding="utf-8")
    result = CollectResult(
        task_id="t1",
        status="found",
        found=True,
        quotes=[Quote(loc="a.txt:1", text="hello  world")],
    )
    with pytest.raises(VerificationError):
        verify_collect_result(result, tmp_path)


def test_collect_path_escape_rejected(tmp_path: Path):
    outside = tmp_path.parent / "outside.txt"
    outside.write_text("secret", encoding="utf-8")
    result = CollectResult(
        task_id="t1",
        status="found",
        found=True,
        quotes=[Quote(loc="../outside.txt:1", text="secret")],
    )
    with pytest.raises(VerificationError):
        verify_collect_result(result, tmp_path)


def test_rewrite_diff_apply_check(tmp_path: Path):
    (tmp_path / "a.txt").write_text("hi\n", encoding="utf-8")
    diff = "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-hi\n+bye\n"
    result = RewriteResult(task_id="t2", status="ok", applied=True, diff=diff)
    assert verify_rewrite_result(result, tmp_path) is result


def test_rewrite_bad_diff_rejected(tmp_path: Path):
    (tmp_path / "a.txt").write_text("hi\n", encoding="utf-8")
    diff = "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-nope\n+bye\n"
    result = RewriteResult(task_id="t2", status="ok", applied=True, diff=diff)
    with pytest.raises(VerificationError):
        verify_rewrite_result(result, tmp_path)
