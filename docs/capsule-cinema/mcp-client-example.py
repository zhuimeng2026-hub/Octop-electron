"""配套 mcp-local-edit-integration.md 的可复用 MCP 客户端示例。

本文件只讲 MCP 协议（initialize / tools/list / tools/call），
不含任何 ffmpeg / PIL / 文件写入逻辑——渲染全部发生在 capsule-cinema 的
MCP server 进程内。2026-12-10 用本脚本实测单镜 local_kenburns 通过。

复用时只需改下面三个常量：
  WORKSPACE   —— 指向 capsule-cinema/output/ 下你自己的工作区
  edit        —— 换成 local_composite 或 video/mode=local_kenburns（见文档 §4）
  request_id  —— 换一个未用过的 ID（同 ID 不同编辑会报 request_id_conflict）
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

# 相对本示例脚本所在仓库推导：docs/capsule-cinema/ -> <repo>/capsule-cinema
ROOT = Path(__file__).resolve().parents[2] / "capsule-cinema"
WORKSPACE = str(ROOT / "output" / "mcp-kenburns-verify-20261210")
PYTHON = ROOT / ".venv" / "Scripts" / "python.exe"
SERVER = ROOT / "scripts" / "mcp_server.py"


def dump(label: str, value) -> None:
    print(f"\n=== {label} ===")
    print(json.dumps(value, ensure_ascii=False, indent=2, default=str), flush=True)


async def call(session: ClientSession, name: str, args: dict) -> dict:
    result = await session.call_tool(name, args)
    payload = None
    for item in result.content:
        text = getattr(item, "text", None)
        if text:
            try:
                payload = json.loads(text)
                break
            except json.JSONDecodeError:
                continue
    if payload is None:
        payload = getattr(result, "structuredContent", None)
    dump(f"tools/call {name}", {"isError": result.isError, "result": payload})
    if result.isError or not payload:
        raise RuntimeError(f"MCP tool {name} failed: {result}")
    return payload


async def main() -> int:
    env = dict(os.environ)
    env["CAPSULE_CINEMA_MCP_LOG_LEVEL"] = "ERROR"
    params = StdioServerParameters(
        command=str(PYTHON),
        args=[str(SERVER)],
        env=env,
        cwd=str(ROOT),
    )
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            info = await session.initialize()
            dump("initialize", {"serverInfo": info.serverInfo.model_dump()})
            tools = await session.list_tools()
            dump("tools/list", [t.name for t in tools.tools])

            snapshot_call = await call(
                session, "read_editable_project", {"workspace_dir": WORKSPACE}
            )
            if not snapshot_call.get("ok"):
                raise RuntimeError("read_editable_project failed")
            project = snapshot_call["data"]
            revision = project["revision"]
            shot_id = project["shots"][0]["id"]
            dump("selected", {"revision": revision, "shot_id": shot_id})

            preview_call = await call(
                session,
                "preview_edit",
                {
                    "workspace_dir": WORKSPACE,
                    "revision": revision,
                    "request_id": "kb-verify-preview-01",
                    "edit": {
                        "kind": "video",
                        "shot_id": shot_id,
                        "mode": "local_kenburns",
                        "prompt": "",
                    },
                },
            )
            if not preview_call.get("ok"):
                raise RuntimeError("preview_edit failed")
            job_id = preview_call["data"]["job_id"]

            for _ in range(120):
                job_call = await call(session, "get_edit_job", {"workspace_dir": WORKSPACE, "job_id": job_id})
                if not job_call.get("ok"):
                    raise RuntimeError("get_edit_job failed")
                state = job_call["data"].get("state")
                if state not in {"queued", "running"}:
                    break
                await asyncio.sleep(0.5)
            else:
                raise TimeoutError("preview job did not finish")

            if state != "ready":
                raise RuntimeError(f"preview job ended as {state}: {job_call['data']}")
            preview_id = job_call["data"]["preview_id"]

            render_call = await call(
                session,
                "render_edit_version",
                {
                    "workspace_dir": WORKSPACE,
                    "revision": revision,
                    "request_id": "kb-verify-render-01",
                    "preview_ids": [preview_id],
                },
            )
            if not render_call.get("ok"):
                raise RuntimeError("render_edit_version failed")
            asset = render_call["data"]["assets"][0]
            output = Path(WORKSPACE) / asset["path"]
            dump("rendered_file", {"path": str(output), "exists": output.is_file(), "bytes": output.stat().st_size if output.is_file() else 0})
            return 0 if output.is_file() else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
