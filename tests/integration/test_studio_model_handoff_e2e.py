"""End-to-end: the server's model reaches the local studio through the shell.

The desktop shell coordinates between the server and the local tools. This
test walks the whole path: the server hands out its active model, the shell
turns it into the environment the studio reads, and the studio's own model
factory picks it up.

It is skipped when the studio is not installed on this machine.
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from octop.infra.utils.ulid import new_ulid

# The studio's model factory reads exactly these names.
STUDIO_ENV_NAMES = ("CREW_MODEL_NAME", "CREW_API_KEY", "CREW_BASE_URL")


def _studio_root() -> Path | None:
    for candidate in (Path("D:/capsule-cinema"), Path("C:/capsule-cinema")):
        if (candidate / "lib" / "src").is_dir():
            return candidate
    return None


@pytest.mark.skipif(_studio_root() is None, reason="Capsule Cinema is not installed here")
async def test_the_studio_reads_the_model_the_server_activated(env, tmp_path: Path):
    """The studio's model comes from the server, not from a local file."""
    c, _, auth = env

    created = await c.post(
        "/api/admin/providers",
        headers=auth,
        json={
            "name": "minimax",
            "kind": "openai",
            "base_url": "https://api.minimaxi.com/v1",
            "api_key": "sk-test-secret",
            "models": [
                {
                    "id": "MiniMax-M3",
                    "name": "MiniMax M3",
                    "enabled": True,
                    "input": ["text"],
                }
            ],
        },
    )
    assert created.status_code == 201
    await c.put(
        "/api/providers/active-model",
        headers=auth,
        json={"provider_name": "minimax", "model": "MiniMax-M3"},
    )

    # The shell's step: read the coordinates from the server.
    r = await c.get("/api/providers/runtime-model", headers=auth)
    assert r.status_code == 200
    body = r.json()
    shell_env = {
        "CREW_MODEL_NAME": body["model"],
        "CREW_API_KEY": body["api_key"],
        "CREW_BASE_URL": body["base_url"],
    }

    # The studio's step: read them from the environment.
    root = _studio_root()
    assert root is not None
    venv_python = root / ".venv" / "Scripts" / "python.exe"
    if not venv_python.is_file():
        venv_python = root / ".venv" / "bin" / "python"
    if not venv_python.is_file():
        pytest.skip("the studio has no local virtual environment")

    script = (
        "import sys, json;"
        f"sys.path.insert(0, {str(root / 'lib')!r});"
        f"sys.path.insert(0, {str(root / 'scripts')!r});"
        "from video_workflows.general_video.agents import get_default_model;"
        "m = get_default_model();"
        "print(json.dumps({'id': m.id, 'base_url': m.base_url,"
        " 'key_set': bool(m.api_key)}))"
    )
    import subprocess

    proc = subprocess.run(
        [str(venv_python), "-c", script],
        cwd=str(root),
        env={**os.environ, **shell_env},
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert proc.returncode == 0, proc.stderr[-800:]
    reported = _last_json(proc.stdout)
    assert reported is not None, proc.stdout[-800:]
    assert reported["id"] == "MiniMax-M3"
    assert reported["base_url"] == "https://api.minimaxi.com/v1"
    assert reported["key_set"] is True


def _last_json(text: str) -> dict | None:
    for line in reversed(text.splitlines()):
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            import json

            parsed = json.loads(line)
        except ValueError:
            continue
        if isinstance(parsed, dict):
            return parsed
    return None
