"""tests/unit/db/test_sqlite_path_isolation.py — 回归守卫。

背景（2026-11-27 夜间全量）：``tests/unit/db/test_db_factory.py`` 的
``test_env_sqlite_path_without_database_section`` 把 ``OCTOP_DATABASE_SQLITE_PATH``
写死成全局共享路径 ``/tmp/custom-octop.db``。夜间任务以非 root 账号跑全量时，
该文件若由别的账号留下（root 属主、``0600``），``sqlite3.connect`` 会抛
``OperationalError: unable to open database file`` —— 用例失败与**产品代码无关**，
是测试自身没有做路径隔离。

本守卫把这类缺陷挡在仓库里：任何测试都不许把 ``OCTOP_DATABASE_SQLITE_PATH``
指向 ``/tmp`` 下的固定全局路径，必须用 ``tmp_path`` 这类每用例唯一目录。

本轮一并覆盖到的两处：``tests/unit/db/test_db_factory.py`` 与
``tests/unit/test_config.py``。
"""

from __future__ import annotations

import ast
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
TESTS_DIR = REPO_ROOT / "tests"
SQLITE_ENV = "OCTOP_DATABASE_SQLITE_PATH"


def _hardcoded_sqlite_paths() -> list[tuple[str, int, str]]:
    """找出把 SQLite 路径环境变量设成绝对 ``/tmp`` 路径的测试。"""
    hits: list[tuple[str, int, str]] = []
    for py in sorted(TESTS_DIR.rglob("*.py")):
        try:
            tree = ast.parse(py.read_text(encoding="utf-8"))
        except (SyntaxError, UnicodeDecodeError):  # pragma: no cover - 解析不了的文件不归本守卫管
            continue
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            func = node.func
            if not (isinstance(func, ast.Attribute) and func.attr == "setenv"):
                continue
            if not node.args:
                continue
            first = node.args[0]
            if not (isinstance(first, ast.Constant) and first.value == SQLITE_ENV):
                continue
            for arg in node.args[1:]:
                value = arg.value if isinstance(arg, ast.Constant) else None
                if isinstance(value, str) and value.startswith("/tmp/"):
                    hits.append((py.relative_to(REPO_ROOT).as_posix(), node.lineno, value))
    return hits


def test_no_test_hardcodes_a_shared_tmp_sqlite_path() -> None:
    """测试不得把 SQLite 路径指向 ``/tmp`` 下的共享全局文件。"""
    hits = _hardcoded_sqlite_paths()
    assert not hits, (
        "这些测试把 "
        + SQLITE_ENV
        + " 指向了 /tmp 下的固定全局路径 —— 别的账号留下的同名文件会让用例以 "
        "OperationalError 失败（与产品代码无关）。请改用 tmp_path 这类每用例唯一目录："
        + ", ".join(f"{path}:{line} -> {value}" for path, line, value in hits)
    )
