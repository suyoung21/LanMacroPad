"""配对码会话：签名 cookie + 服务端单会话槽位。

新设备配对会替换旧会话；PC 端可主动剔除。HTTP 与 WS 共用同一套校验。
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import datetime

from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from . import state

COOKIE_NAME = "lamp_session"
MAX_AGE = 30 * 24 * 3600
SESSION_KEY = "uid"
PAIR_KEY = "pc"
SID_KEY = "sid"

_active: dict[str, str] | None = None


def _pair_fingerprint() -> str:
    code = str(state.get_config().get("pair_code") or "")
    return hashlib.sha256(code.encode("utf-8")).hexdigest()[:16]


def _serializer() -> URLSafeTimedSerializer:
    secret = state.get_config().get("session_secret")
    if not secret:
        raise RuntimeError("session_secret 未初始化")
    return URLSafeTimedSerializer(secret, salt="lan-macro-pad")


def check_pair_code(code: object) -> bool:
    expected = state.get_config().get("pair_code")
    return isinstance(code, str) and bool(expected) and code == expected


def create_token(client: str = "") -> str:
    """生成 token 并占用唯一的会话槽位；旧 token 立即失效。"""
    global _active
    sid = secrets.token_urlsafe(18)
    _active = {
        "sid": sid,
        "client": (client or "未知设备")[:60],
        "at": datetime.now().strftime("%H:%M:%S"),
    }
    return _serializer().dumps({
        SESSION_KEY: "paired",
        PAIR_KEY: _pair_fingerprint(),
        SID_KEY: sid,
    })


def verify_token(token: str | None) -> bool:
    if not token or not _active:
        return False
    try:
        data = _serializer().loads(token, max_age=MAX_AGE)
    except (BadSignature, SignatureExpired):
        return False
    return (
        isinstance(data, dict)
        and data.get(SESSION_KEY) == "paired"
        and data.get(PAIR_KEY) == _pair_fingerprint()
        and data.get(SID_KEY) == _active["sid"]
    )


def session_info(phone_online: bool = False) -> dict[str, object]:
    """返回配对会话信息。

    ``paired`` 表示授权关系，``phone_online`` 表示手机 WebSocket 当前是否连着，
    两者互不等价：手机关掉页面后配对仍然保留。
    """
    if not _active:
        return {"paired": False, "client": "", "at": "", "phone_online": False}
    return {
        "paired": True,
        "client": _active["client"],
        "at": _active["at"],
        "phone_online": bool(phone_online),
    }


def clear_session() -> dict[str, object]:
    global _active
    previous = session_info()
    _active = None
    return previous
