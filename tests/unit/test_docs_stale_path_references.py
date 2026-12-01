"""tests/unit/test_docs_stale_path_references.py

守「文档里引用**已删除的源码路径**时必须承认它没了」这条线。

背景：2026-12-01 的 Windows 交付形态收口删掉了 `scripts/pack_green_client.py`
与 `desktop/src/build/installer.nsh`，但 `docs/desktop-windows-build.md` 里
还留着一条 `python scripts/pack_green_client.py ...` 的可执行命令块——脚本已经
不在仓库里，照抄必然报「No such file or directory」。这是「文档滞后于代码」里
最容易被忽略的一类：不是描述过时，而是**给出跑不通的命令**。

为什么只盯这两个文件，而不是扫全 `docs/`：

全量扫描会误报大量**省略前缀**的路径——文档里普遍写 `main/index.ts`
（实为 `desktop/src/main/index.ts`）、`infra/agents/manager.py`（实为
`src/octop/infra/agents/manager.py`）、`layouts/sidebarNav.ts`
（实为 `dashboard/src/layouts/sidebarNav.ts`），前缀层数不统一、无法可靠解析。
把守卫做成「逐个修全仓库历史文档的路径写法」是巨大的无关改动，不该由这条
守卫强加。

所以这里的定位是**精准回归钉子**：盯住本次收口实际删掉的那两个文件，
外加一条通用规则——文档里出现**可执行命令**调用某个仓库内脚本时，
那个脚本必须存在（这一条覆盖未来的同类问题，不依赖具体文件名）。
"""

from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
DOCS_DIR = REPO_ROOT / "docs"

# 本次收口删除的文件：文档提到它们时必须说明已经删了。
_REMOVED_IN_RELEASES = (
    "scripts/pack_green_client.py",
    "desktop/src/build/installer.nsh",
)

# 显式承认「这个东西没了」的措辞。
_DELETED_MARKERS = (
    "已删除",
    "已移除",
    "已删",
    "已退役",
    "不再产出",
    "不再使用",
    "已不适用",
    "不适用",
    "已随",
    "随之删除",
    "一并删除",
    "整条删除",
    "删掉",
)

# 「已于 <日期> 删除」这类带日期的写法，日期本身不确定，用单独一条正则。
_DELETED_WITH_DATE_RE = re.compile(r"已于[^，。；]{0,20}(删除|移除|退役)")

# 「删 `x.py`」这种动词 + 宾语的简写：删除动作必须紧挨着路径引用。
_DELETE_VERB_RE = re.compile(r"(删(除|掉)?)\s*[`'\"]?")


def _is_acknowledged(line: str) -> bool:
    """这一行是否承认了「引用的东西已经没了」。"""
    if any(marker in line for marker in _DELETED_MARKERS):
        return True
    if _DELETED_WITH_DATE_RE.search(line):
        return True
    # 「删 `x.py`」：动词后面紧跟路径引用才算数
    return bool(_DELETE_VERB_RE.search(line))


# 代码块里调用仓库内脚本的写法：`python scripts/x.py` / `bash scripts/x.sh` …
_INVOKE_RE = re.compile(
    r"(?<![\w./-])"
    # 允许 `uv run python x.py` 这种带前置包装的写法
    r"(?:uv\s+run\s+)?"
    r"(?:python3?|bash|sh|pwsh|powershell|node)\s+"
    r"(?P<path>[A-Za-z0-9_./-]+\.(?:py|ps1|sh|bat|mjs|cjs))"
)

# 文档里省略前缀时，脚本实际可能落在这些根下。
_PATH_ROOTS = (
    "",
    "src/octop/",
    "desktop/src/",
    "dashboard/src/",
    "scripts/",
    "utils/",
    "remotion/",
)

# 这些路径不查：机器上的绝对路径、上游依赖库内部路径。
_EXTERNAL_HEADS = frozenset(
    {
        "lib",
        "upstream",
        "vendor",
        "third_party",
        "node_modules",
        "octop_harness",
        "octop_gateway",
        "octop_memory",
        "octop_browser",
        "teams",
        "builtin",
        "langchain",
        "langchain_core",
        "harness_agent",
    }
)


# 待做条目里提到的、尚未创建的脚本不算 stale——
# `docs/backlog.md` 的条目写的是「要做成什么样」，目标文件本来就不存在。
# 判据：该行所在文档是 backlog，且该行在「步骤」/「验收命令」段落里。
_PENDING_TARGET_RE = re.compile(r"(待实施|待做|待建|步骤|验收命令|前置条件)")


def _is_pending_target(doc: Path, lines: list[str], lineno: int) -> bool:
    """这一行是不是待做条目里「将来要建」的目标脚本。

    判据看**上下文**而不只是本行：`docs/backlog.md` 的条目先写「步骤 1. 建
    `tests/evals/validate_tasks.py`」，再在「验收命令」段落里给出运行它的那行，
    本行本身不含任何提示词。
    """
    if doc.name != "backlog.md":
        return False
    # 往前回看一小段（同一段落的上下文）
    for offset in range(1, 12):
        idx = lineno - 1 - offset
        if idx < 0:
            break
        prev = lines[idx]
        if prev.startswith("#"):
            break  # 碰到下一个标题，说明换段落了
        if _PENDING_TARGET_RE.search(prev):
            return True
    return False


def _is_external(script: str) -> bool:
    """这条引用指向仓库之外吗（绝对路径、上游库内部路径）。"""
    if script.startswith("/") or script.startswith("~"):
        return True
    if "/" not in script:
        return True
    return script.split("/", 1)[0] in _EXTERNAL_HEADS


def _iter_doc_files() -> list[Path]:
    """参与守卫的文档：活跃文档，排除归档与 ADR。

    * `docs/archive/` —— 按 `docs/README.md` 规则是「历史证据，不是实现依据」，
      里面的路径本来就指向当时的旧结构，改它反而破坏归档的真实性；
    * `docs/adr/` —— 决策记录按惯例不改写（当时记录的就是当时的事实）。
    """
    files = []
    for path in sorted(DOCS_DIR.rglob("*.md")):
        rel = path.relative_to(DOCS_DIR)
        if rel.parts and rel.parts[0] in {"archive", "adr"}:
            continue
        files.append(path)
    return files


@lru_cache(maxsize=1)
def _files_by_name() -> dict[str, list[Path]]:
    """仓库里每个文件名对应哪些文件（排除依赖与版本控制目录）。"""
    index: dict[str, list[Path]] = {}
    skip = {".git", "node_modules", ".venv", "venv", "__pycache__", ".mypy_cache", ".ruff_cache"}
    for path in REPO_ROOT.rglob("*"):
        if not path.is_file() or skip & set(path.parts):
            continue
        # 隐藏目录整体排除：pytest 的 basetemp（pyproject 的 addopts 里
        # `--basetemp=./.pytest-tmp`）在运行期间会把渲染模板复制进树里，
        # 冒出多个同名 launch.mjs，让下面「同名文件唯一 = 省略前缀的写法」
        # 这条兜底判据失效——文档引用 `renderer/launch.mjs`（实为
        # `remotion/launch.mjs`）会被误判成「仓库里没有这个脚本」。
        if any(part.startswith(".") for part in path.parts):
            continue
        index.setdefault(path.name, []).append(path)
    return index


def _exists_somewhere(rel_path: str) -> bool:
    """路径在仓库某处存在吗（允许省略前缀的写法）。

    文档省略的前缀层数不统一（`renderer/launch.mjs` 实为 `remotion/launch.mjs`，
    `main/index.ts` 实为 `desktop/src/main/index.ts`），无法逐一枚举，所以最后
    按**文件名**兜底：同名文件存在且唯一时视为省略前缀的写法。
    """
    for root in _PATH_ROOTS:
        if (REPO_ROOT / root / rel_path).exists():
            return True
    return len(_files_by_name().get(Path(rel_path).name, ())) == 1


def _lines_of(doc: Path) -> list[str]:
    return doc.read_text(encoding="utf-8").splitlines()


@pytest.mark.parametrize(
    "removed",
    _REMOVED_IN_RELEASES,
    ids=lambda p: p,
)
@pytest.mark.parametrize("doc", _iter_doc_files(), ids=lambda p: str(p.relative_to(REPO_ROOT)))
def test_removed_path_mentions_are_acknowledged(doc: Path, removed: str) -> None:
    """文档提到已删除的路径时，必须在同一行说明它已经没了。"""
    offenders = [
        f"{doc.relative_to(REPO_ROOT)}:{lineno}: {removed!r} 未标注已删除"
        for lineno, line in enumerate(_lines_of(doc), start=1)
        if removed in line and not _is_acknowledged(line)
    ]
    assert not offenders, (
        "文档引用了已删除的路径，且未说明它已删除（读者会以为它还能用）：\n" + "\n".join(offenders)
    )


@pytest.mark.parametrize("doc", _iter_doc_files(), ids=lambda p: str(p.relative_to(REPO_ROOT)))
def test_no_executable_command_calls_missing_script(doc: Path) -> None:
    """代码块里的命令不得调用仓库里不存在的脚本。

    这条不依赖具体文件名，覆盖未来的同类问题。
    """
    lines = _lines_of(doc)
    in_code_block = False
    offenders: list[str] = []
    for lineno, line in enumerate(lines, start=1):
        stripped = line.strip()
        if stripped.startswith("```"):
            in_code_block = not in_code_block
            continue
        if not in_code_block:
            continue
        # 注释行允许解释「已删除」
        if stripped.startswith(("#", "//", ">")):
            continue
        for match in _INVOKE_RE.finditer(line):
            script = match.group("path")
            if _is_external(script) or _exists_somewhere(script):
                continue
            if _is_pending_target(doc, lines, lineno):
                continue
            if _is_acknowledged(line):
                continue
            offenders.append(f"{doc.relative_to(REPO_ROOT)}:{lineno}: {script!r}")
    assert not offenders, "代码块里的命令调用了仓库里不存在的脚本（照抄必然失败）：\n" + "\n".join(
        offenders
    )


def test_the_known_regression_is_fixed() -> None:
    """钉住本次修的那一条：pack_green_client.py 的可执行命令块不许复现。"""
    doc = DOCS_DIR / "desktop-windows-build.md"
    text = doc.read_text(encoding="utf-8")

    # 不允许再出现「调用已删脚本」的可执行写法
    assert "python scripts/pack_green_client.py" not in text
    # 但文档应保留「它被删了」的交代，供对照
    assert "pack_green_client.py" in text
    assert "已于 2026-12-01 删除" in text
