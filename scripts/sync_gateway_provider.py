"""Sync the Octop LLM provider from the git-ignored root .env.

Real values (base URL, API key, model id) live only in `<repo>/.env` under
`OCTOP_GATEWAY_*`. This script never embeds them and never prints the key.
Run it after editing .env so the desktop shell injects the new coordinates
into the Capsule Cinema MCP child process via /api/providers/runtime-model.
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ENV_FILE = REPO_ROOT / ".env"
DEFAULT_DB = Path.home() / ".octop" / "octop.db"

PREFIX = "OCTOP_GATEWAY_"
KEYS = {
    "name": PREFIX + "PROVIDER",
    "base_url": PREFIX + "BASE_URL",
    "api_key": PREFIX + "API_KEY",
    "model": PREFIX + "MODEL",
}
DB_KEY = PREFIX + "DB"


def load_env_file(path: Path) -> dict[str, str]:
    """Parse KEY=VALUE without overriding values already in os.environ."""
    import os

    values: dict[str, str] = {}
    for raw in path.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].strip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip("'\"")
        if key and key not in os.environ:
            values[key] = value
    return values


def read_config(env_file: Path) -> dict[str, str]:
    values = load_env_file(env_file)
    config: dict[str, str] = {}
    for field, key in KEYS.items():
        value = (values.get(key) or "").strip()
        if not value:
            raise SystemExit(f"missing {key} in {env_file}")
        config[field] = value
    config["base_url"] = config["base_url"].rstrip("/")
    return config


def sync(config: dict[str, str], db_path: Path) -> tuple[str, str]:
    if not db_path.exists():
        raise SystemExit(f"database not found: {db_path}")
    now = int(time.time())
    name = config["name"]
    conn = sqlite3.connect(db_path)
    try:
        models_json = json.dumps(
            [{"id": config["model"], "name": config["model"], "enabled": True,
              "input": True, "thinking": False}]
        )
        note = "new-api gateway (from .env)"
        exists = conn.execute("SELECT id FROM providers WHERE name=?", (name,)).fetchone()
        if exists:
            conn.execute(
                "UPDATE providers SET kind='openai', base_url=?, api_key=?, models_json=?, "
                "note=?, enabled=1, updated_at=? WHERE name=?",
                (config["base_url"], config["api_key"], models_json, note, now, name),
            )
        else:
            conn.execute(
                "INSERT INTO providers(name,kind,base_url,api_key,models_json,note,enabled,"
                "created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (name, "openai", config["base_url"], config["api_key"], models_json,
                 note, 1, now, now),
            )
        active = f"{name}/{config['model']}"
        conn.execute(
            "INSERT INTO settings(key,value) VALUES('active_model',?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (active,),
        )
        conn.commit()
        return name, active
    finally:
        conn.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=DEFAULT_ENV_FILE)
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    args = parser.parse_args()

    values = load_env_file(args.env_file)
    config = read_config(args.env_file)
    db_path = args.db
    if db_path == DEFAULT_DB and values.get(DB_KEY, "").strip():
        db_path = Path(values[DB_KEY].strip())
    name, active = sync(config, db_path)
    print(f"provider={name} base_url={config['base_url']} active_model={active}")
    print("api_key: loaded from .env (not printed)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
