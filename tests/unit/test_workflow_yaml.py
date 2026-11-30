"""守卫 .github/workflows/ 下的工作流文件能被 YAML 唯一解析。

背景：把上游的工作流移植进二开仓库时，两边各有一个同名的 `dashboard` job，
合并后同一个 YAML 里出现了两个 `dashboard:` 键。GitHub 解析这种重复键会
直接判定工作流文件非法，于是**整个工作流作废**——不是某个 job 失败，而是
一个 job 都不跑。外部表现是每次 push 都留下一条 0 job 的失败 run，且工作流
名退化成文件路径 `.github/workflows/ci.yml`（因为 GitHub 连 `name:` 都读
不到）。这类故障很安静：没有 job 日志，只有一条红。

普通 YAML 解析器（PyYAML 默认）对重复键是**后者覆盖前者**，不报错，所以
光跑一遍 `yaml.safe_load` 检不出来。本模块用一个拒绝重复键的 loader 来
解析每个工作流文件，并在解析失败时把文件名和出错位置一起报出来。

同类检查同样适用于仓库里其它需要唯一键的 YAML，但那些文件有各自的解析器
在用；本用例只守 GitHub 工作流这一类——它们的失效模式最隐蔽。
"""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml
from yaml.resolver import BaseResolver

_REPO_ROOT = Path(__file__).resolve().parents[2]
_WORKFLOWS_DIR = _REPO_ROOT / ".github" / "workflows"


class _UniqueKeyLoader(yaml.SafeLoader):
    """PyYAML 的 SafeLoader，但重复键抛错而不是后者覆盖前者。"""


def _construct_unique_mapping(
    loader: yaml.SafeLoader, node: yaml.MappingNode, deep: bool = False
) -> dict[object, object]:
    mapping: dict[object, object] = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in mapping:
            raise yaml.YAMLError(
                f"重复键 {key!r}（行 {key_node.start_mark.line + 1}，"
                f"先出现的在行 {mapping[key][1]}）"
            )
        mapping[key] = (
            loader.construct_object(value_node, deep=deep),
            key_node.start_mark.line + 1,
        )
    return {k: v[0] for k, v in mapping.items()}


_UniqueKeyLoader.add_constructor(BaseResolver.DEFAULT_MAPPING_TAG, _construct_unique_mapping)


def _workflow_files() -> list[Path]:
    if not _WORKFLOWS_DIR.is_dir():
        return []
    return sorted(_WORKFLOWS_DIR.glob("*.yml"))


@pytest.mark.parametrize("workflow", _workflow_files(), ids=lambda p: p.name)
def test_workflow_file_has_no_duplicate_yaml_keys(workflow: Path) -> None:
    """工作流文件必须能被唯一解析——重复键会让 GitHub 直接作废整个工作流。"""
    text = workflow.read_text(encoding="utf-8")
    try:
        yaml.load(text, Loader=_UniqueKeyLoader)
    except yaml.YAMLError as exc:  # pragma: no cover - 失败即本用例的断言
        pytest.fail(f"{workflow.name} 解析失败（GitHub 会判定该工作流非法）：{exc}")


@pytest.mark.parametrize("workflow", _workflow_files(), ids=lambda p: p.name)
def test_workflow_declares_jobs(workflow: Path) -> None:
    """工作流必须声明至少一个 job——否则 GitHub 会因“没有可运行的 job”而拒绝。"""
    data = yaml.safe_load(workflow.read_text(encoding="utf-8"))
    assert isinstance(data, dict), f"{workflow.name} 顶层不是映射"
    jobs = data.get("jobs")
    assert isinstance(jobs, dict) and jobs, f"{workflow.name} 没有声明任何 job"
