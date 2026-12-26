#!/usr/bin/env python3
"""notify-feishu.py —— 把 nightly 的通知正文发到飞书群。

用法：
    notify-feishu.py <正文文件>

正文文件就是 run-full-test.sh 已经写好的 remediation-notification.txt
（或 preflight-notification.txt），这里原样转发。

为什么不用 OCTOP_NIGHTLY_WEBHOOK：那个是纯文本 POST，飞书群机器人
收不了。飞书应用消息走 im/v1/messages，要 Bearer token + JSON 体。

凭据来源（按序）：
    1. 环境变量 FEISHU_APP_ID / FEISHU_APP_SECRET / FEISHU_CHAT_ID
    2. /opt/envctl 凭据仓（FEISHU_NIGHTLY_APP_ID / _APP_SECRET / _CHAT_ID）——真源
    3. /root/.claude/settings.json 的 env 段（兜底）

退出码：0 发出去了；1 没发出（缺凭据 / 接口报错），原因打到 stderr。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.error
import urllib.request

AUTH_URL = "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal"
MSG_URL = "https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id"
SETTINGS = "/root/.claude/settings.json"
ENVCTL = "/opt/envctl/bin/envctl"


def _settings_env() -> dict:
    try:
        with open(SETTINGS, encoding="utf-8") as fh:
            return json.load(fh).get("env", {}) or {}
    except (OSError, ValueError):
        return {}


def _envctl_get(key: str) -> str | None:
    """从凭据仓 /opt/envctl/credentials 取一个键。真源优先于 settings.json。"""
    if not (os.path.isfile(ENVCTL) and os.access(ENVCTL, os.X_OK)):
        return None
    try:
        out = subprocess.run(
            [ENVCTL, "creds", "--show", key],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    value = (out.stdout or "").strip()
    return value if out.returncode == 0 and value else None



def _post(url: str, payload: dict, token: str | None = None) -> dict:
    headers = {"Content-Type": "application/json; charset=utf-8"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> int:
    if len(sys.argv) != 2:
        print("用法：notify-feishu.py <正文文件>", file=sys.stderr)
        return 1
    try:
        with open(sys.argv[1], encoding="utf-8") as fh:
            text = fh.read().strip()
    except OSError as exc:
        print(f"读不到通知正文：{exc}", file=sys.stderr)
        return 1
    if not text:
        print("通知正文为空，跳过", file=sys.stderr)
        return 1

    # 取源优先级：环境变量 → envctl 凭据仓 → settings.json。
    # envctl 是真源（/opt/envctl/credentials/feishu.conf），settings.json 只做兜底。
    cfg = _settings_env()
    app_id = os.environ.get("FEISHU_APP_ID") or _envctl_get("FEISHU_NIGHTLY_APP_ID") or cfg.get("FEISHU_APP_ID")
    app_secret = (
        os.environ.get("FEISHU_APP_SECRET")
        or _envctl_get("FEISHU_NIGHTLY_APP_SECRET")
        or cfg.get("FEISHU_APP_SECRET")
    )
    chat_id = os.environ.get("FEISHU_CHAT_ID") or _envctl_get("FEISHU_NIGHTLY_CHAT_ID") or cfg.get("FEISHU_CHAT_ID")
    if not (app_id and app_secret and chat_id):
        print("缺飞书凭据（FEISHU_APP_ID/SECRET/CHAT_ID），未发送", file=sys.stderr)
        return 1

    try:
        auth = _post(AUTH_URL, {"app_id": app_id, "app_secret": app_secret})
        if auth.get("code") != 0:
            print(f"取 tenant_access_token 失败：{auth.get('msg')}", file=sys.stderr)
            return 1
        token = auth["tenant_access_token"]
        sent = _post(
            MSG_URL,
            {
                "receive_id": chat_id,
                "msg_type": "text",
                "content": json.dumps({"text": text}, ensure_ascii=False),
            },
            token,
        )
        if sent.get("code") != 0:
            print(f"发群消息失败：{sent.get('msg')}", file=sys.stderr)
            return 1
    except (urllib.error.URLError, OSError, ValueError, KeyError) as exc:
        print(f"飞书通知异常：{exc}", file=sys.stderr)
        return 1
    print("飞书通知已发送")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
