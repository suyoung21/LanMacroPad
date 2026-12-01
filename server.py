"""局域网手机宏键盘：FastAPI 入口。开发用 `python server.py`，日常用 run.bat。

AI 生成声明：本项目初始代码由 AI 助手（WorkBuddy / 腾讯混元）辅助生成，
已由作者在真实 Windows 环境中验证与维护。详见 README.md 第 9 节。
"""

from __future__ import annotations

import asyncio
import io
import logging
import os
import socket
import sys
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

import psutil
import qrcode
import uvicorn
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from qrcode.image.svg import SvgPathImage

from app import actions, auth, hotkey, state
from app.adapters import elevation
from app.adapters.app_icon import extract_icon
from app.adapters.monitor import MonitorSampler
from app.lock_state import LockWatcher, is_session_locked
from app.ws import Connection, ConnectionManager

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"
PID_PATH = BASE_DIR / "data" / "server.pid"
LOG_PATH = state.DATA_DIR / "server.log"
uvicorn_server: uvicorn.Server | None = None


def reset_log_file() -> None:
    """每次服务生命周期开始/结束时清空日志，页面只看当前这次运行的记录。"""
    state.DATA_DIR.mkdir(parents=True, exist_ok=True)
    LOG_PATH.write_text("", encoding="utf-8")


reset_log_file()

# pythonw.exe 没有控制台，sys.stdout / sys.stderr 都是 None。
# 用空流接住，避免 uvicorn 首次写日志就抛 AttributeError；真正的日志统一走 FileHandler。
if sys.stdout is None:
    sys.stdout = io.StringIO()
if sys.stderr is None:
    sys.stderr = io.StringIO()

LOG = logging.getLogger("lan-macro-pad")
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    handlers=[logging.FileHandler(LOG_PATH, encoding="utf-8"), logging.StreamHandler()],
)

manager = ConnectionManager()
sampler = MonitorSampler()
lock_watcher = LockWatcher(on_change=lambda locked: manager.broadcast({"type": "lock", "locked": locked}))

EVENTS: list[dict[str, str]] = []
MAX_EVENTS = 300
PHONE_CONNECTED = False

SOURCE_LABELS = {
    "phone": "手机",
    "preview": "电脑预览",
    "admin": "电脑",
    "unknown": "未知设备",
}


def source_of(client: str) -> tuple[str, str]:
    """按 WebSocket 客户端标识判断动作来源，不信任前端自报字段。"""
    name = (client or "").lower()
    if name == "phone" or name.startswith("phone-"):
        return "phone", SOURCE_LABELS["phone"]
    if name == "preview" or name.startswith("preview-"):
        return "preview", SOURCE_LABELS["preview"]
    if name == "admin":
        return "admin", SOURCE_LABELS["admin"]
    return "unknown", SOURCE_LABELS["unknown"]


def session_payload() -> dict[str, object]:
    """配对信息 + 手机实时在线状态，供管理页和 WS 推送共用。"""
    return auth.session_info(phone_online=PHONE_CONNECTED)


async def broadcast_session() -> None:
    await manager.broadcast({"type": "session", "session": session_payload()})


def add_event(kind: str, text: str) -> dict[str, str]:
    event = {
        "at": datetime.now().strftime("%H:%M:%S"),
        "kind": kind,
        "text": text,
    }
    EVENTS.append(event)
    if len(EVENTS) > MAX_EVENTS:
        del EVENTS[:len(EVENTS) - MAX_EVENTS]
    LOG.info("EVENT [%s] %s", kind, text)
    return event


async def emit_event(kind: str, text: str) -> dict[str, str]:
    event = add_event(kind, text)
    await manager.broadcast({"type": "event", "event": event})
    return event


async def stats_loop() -> None:
    while True:
        await asyncio.sleep(5)
        if manager.count:
            await manager.broadcast({"type": "stats", "stats": sampler.sample()})


@asynccontextmanager
async def lifespan(_: FastAPI):
    state.init_data()
    PID_PATH.write_text(str(os.getpid()), encoding="utf-8")
    await lock_watcher.start()
    stats_task = asyncio.create_task(stats_loop(), name="stats-broadcast")
    LOG.info("LanMacroPad ready: http://%s:%s", lan_ip(), state.get_config().get("port"))
    await emit_event("service", f"服务已启动：http://{lan_ip()}:{state.get_config().get('port')}/")
    # 「运行环境」不再占一块卡片，改成启动时往日志打一行：
    # 服务以什么权限在跑、当前前台是谁、快捷键会不会被 UIPI 拦。
    add_event("env", await asyncio.to_thread(elevation.summary))
    try:
        yield
    finally:
        await emit_event("service", "服务已关闭")
        stats_task.cancel()
        await lock_watcher.stop()
        try:
            await stats_task
        except asyncio.CancelledError:
            pass
        sampler.close()
        PID_PATH.unlink(missing_ok=True)


app = FastAPI(title="LanMacroPad", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")


@app.middleware("http")
async def no_cache_for_pages(request: Request, call_next):
    """页面和静态脚本不缓存，避免改版后旧 shared.js 被当成经典脚本加载。"""
    response = await call_next(request)
    path = request.url.path
    if path.startswith("/static/") or path in {"/", "/admin", "/login"}:
        response.headers["Cache-Control"] = "no-cache"
    return response


def lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            return sock.getsockname()[0]
    except OSError:
        pass
    try:
        for addrs in psutil.net_if_addrs().values():
            for addr in addrs:
                if addr.family == socket.AF_INET and not addr.address.startswith("127."):
                    return addr.address
    except Exception:
        pass
    return "127.0.0.1"


LOCAL_HOSTS = {"127.0.0.1", "::1", "::ffff:127.0.0.1"}


def _is_local(client: Any) -> bool:
    """本机回环地址免配对；局域网设备必须走 cookie。"""
    return bool(client and getattr(client, "host", "") in LOCAL_HOSTS)


def _is_authed(request: Request) -> bool:
    return _is_local(request.client) or auth.verify_token(request.cookies.get(auth.COOKIE_NAME))


def _require_api(request: Request) -> None:
    if not _is_authed(request):
        raise HTTPException(status_code=401, detail="未配对")


def _require_page(request: Request) -> Response | None:
    if _is_authed(request):
        return None
    return RedirectResponse("/login", status_code=303)


class PairBody(BaseModel):
    code: str


class LayoutBody(BaseModel):
    revision: int | None = None
    slots: list[dict[str, Any]]


class CodeBody(BaseModel):
    code: str


class PathsBody(BaseModel):
    paths: list[str]


class LangBody(BaseModel):
    lang: str


class ClientLogBody(BaseModel):
    message: str
    source: str = ""


@app.get("/")
async def phone_page(request: Request):
    denied = _require_page(request)
    return denied or FileResponse(WEB_DIR / "index.html")


@app.get("/login")
async def login_page(request: Request):
    if _is_authed(request):
        return RedirectResponse("/", status_code=303)
    return FileResponse(WEB_DIR / "login.html")


@app.get("/admin")
async def admin_page(request: Request):
    denied = _require_page(request)
    return denied or FileResponse(WEB_DIR / "admin.html")


@app.post("/api/auth/pair")
async def pair(request: Request, body: PairBody):
    if not auth.check_pair_code(body.code):
        return JSONResponse({"ok": False, "message": "配对码不正确"}, status_code=401)
    client = request.client.host if request.client else "未知设备"
    previous = session_payload()
    token = auth.create_token(client)
    if previous.get("paired"):
        await emit_event("session", f"新设备已替换旧配对：{client}")
    else:
        await emit_event("session", f"手机已配对：{client}")
    await broadcast_session()
    response = JSONResponse({"ok": True})
    response.set_cookie(
        auth.COOKIE_NAME, token,
        max_age=auth.MAX_AGE, httponly=True, samesite="lax", path="/",
    )
    return response


@app.post("/api/auth/logout")
async def logout():
    response = JSONResponse({"ok": True})
    response.delete_cookie(auth.COOKIE_NAME, path="/")
    return response


@app.get("/api/auth/session")
async def get_session(request: Request):
    _require_api(request)
    return session_payload()


@app.post("/api/auth/kick")
async def kick_device(request: Request):
    if not _is_local(request.client):
        raise HTTPException(status_code=403, detail="仅本机可以剔除设备")
    previous = auth.clear_session()
    await emit_event("session", f"已在电脑端剔除设备：{previous.get('client') or '未知设备'}")
    await broadcast_session()
    await manager.broadcast({"type": "reauth", "reason": "kicked"})
    return {"ok": True}


def _search_roots() -> list[Path]:
    """按名字找本地文件时的搜索根目录。

    全部由当前用户的环境变量推导，不写死任何机器上的绝对路径，
    因此整个程序目录可以直接拷给别人用。需要额外的搜索位置时，
    在环境变量 LAMP_SEARCH_ROOTS 里用分号列出即可。
    """
    candidates = [
        Path.home() / "Desktop",
        Path.home() / "Downloads",
        Path.home() / "Documents",
        Path.home(),
    ]
    for var in ("ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"):
        value = os.environ.get(var)
        if value:
            candidates.append(Path(value))
    system_root = os.environ.get("SystemRoot")
    if system_root:
        candidates.append(Path(system_root) / "System32")
    for extra in os.environ.get("LAMP_SEARCH_ROOTS", "").split(os.pathsep):
        if extra.strip():
            candidates.append(Path(extra.strip()))

    roots: list[Path] = []
    seen: set[str] = set()
    for root in candidates:
        key = os.path.normcase(str(root))
        if key in seen or not root.is_dir():
            continue
        seen.add(key)
        roots.append(root)
    return roots


def _find_local_file(name: str) -> str:
    """按名字找本地文件：先按 PATH / 注册表 App Paths 直查，再退化成磁盘扫描。"""
    raw = state.strip_quotes(name)
    if not raw:
        return ""
    direct = state.resolve_target(raw)
    if direct and Path(direct).is_file():
        return direct

    needle = os.path.normcase(os.path.basename(raw))
    skip = {"node_modules", ".git", "__pycache__", "AppData"}
    visited = 0
    for root in _search_roots():
        for dirpath, dirs, files in os.walk(root):
            dirs[:] = [d for d in dirs if d not in skip]
            depth = len(Path(dirpath).relative_to(root).parts)
            if depth >= 5:
                dirs[:] = []
            visited += 1
            if visited > 20000:
                break
            for filename in files:
                if os.path.normcase(filename) == needle:
                    return str(Path(dirpath) / filename)
    return ""


@app.get("/api/resolve-path")
async def resolve_path(request: Request, name: str = ""):
    _require_api(request)
    found = await asyncio.to_thread(_find_local_file, name)
    return {"path": found}


@app.get("/api/state")
async def get_state(request: Request):
    _require_api(request)
    layout = state.get_layout()
    return {
        "revision": layout["revision"],
        "slots": layout["slots"],
        "locked": lock_watcher.locked,
        "stats": sampler.sample(),
    }


@app.get("/api/hotkey/check")
async def check_hotkey(request: Request, combo: str = ""):
    """快捷键校验与规范化：win+r → Win + R。"""
    _require_api(request)
    try:
        normalized = hotkey.normalize(combo)
    except hotkey.HotkeyError as exc:
        return {"ok": False, "message": str(exc)}
    return {"ok": True, "combo": normalized}


@app.get("/api/config")
async def get_config(request: Request):
    _require_api(request)
    config = state.get_config()
    return {
        "pair_code": config.get("pair_code"),
        "host": config.get("host"),
        "port": config.get("port"),
        "volume_step": config.get("volume_step"),
        "brightness_step": config.get("brightness_step"),
        "ui_lang": config.get("ui_lang") or "zh",
        "allowed_paths": config.get("allowed_paths") or [],
        "ip": lan_ip(),
    }


@app.get("/api/lang")
async def get_lang():
    """界面语言是全局设置：登录页还没配对，也要能读到，所以不校验会话。"""
    return {"lang": "en" if (state.get_config().get("ui_lang") == "en") else "zh"}


@app.put("/api/lang")
async def set_lang(request: Request, body: LangBody):
    """配置页切换语言后落库，并广播给手机端与预览帧。"""
    _require_api(request)
    lang = "en" if body.lang == "en" else "zh"
    await state.update_config({"ui_lang": lang})
    await manager.broadcast({"type": "lang", "lang": lang})
    return {"ok": True, "lang": lang}


@app.put("/api/config/layout")
async def put_layout(request: Request, body: LayoutBody):
    _require_api(request)
    try:
        layout = await state.update_layout(body.slots, body.revision)
    except state.RevisionConflict as exc:
        return JSONResponse(
            {"ok": False, "message": "配置已被其他标签页修改，请刷新页面后重试", "current": exc.current},
            status_code=409,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    await manager.broadcast({"type": "layout", "revision": layout["revision"], "slots": layout["slots"]})
    return {"ok": True, "revision": layout["revision"]}


@app.post("/api/config/pair-code")
async def set_pair_code(request: Request, body: CodeBody):
    _require_api(request)
    code = body.code.strip()
    if not code:
        raise HTTPException(status_code=422, detail="配对码不能为空")
    await state.update_config({"pair_code": code})
    auth.clear_session()
    await emit_event("session", "配对码已修改，在线设备需重新配对")
    await manager.broadcast({"type": "reauth", "reason": "pair_code"})
    await broadcast_session()
    return {"ok": True}


@app.get("/api/config/paths")
async def get_paths(request: Request):
    _require_api(request)
    return {"paths": state.get_config().get("allowed_paths") or []}


@app.post("/api/config/paths")
async def set_paths(request: Request, body: PathsBody):
    _require_api(request)
    cleaned: list[str] = []
    for raw in body.paths:
        if not isinstance(raw, str) or not raw.strip():
            continue
        path = state.normalize_path(raw.strip())
        if path not in cleaned:
            cleaned.append(path)
    await state.update_config({"allowed_paths": cleaned})
    return {"ok": True, "paths": cleaned}


@app.post("/api/log/client")
async def log_client_error(request: Request, body: ClientLogBody):
    """前端把初始化/脚本错误写进日志，便于在配置页直接看到。"""
    _require_api(request)
    source = (body.source or "前端")[:20]
    message = (body.message or "").strip()[:500]
    if not message:
        return {"ok": False}
    await emit_event("error", f"[{source}] {message}")
    return {"ok": True}


@app.get("/api/logs")
async def get_logs(request: Request, limit: int = 300):
    _require_api(request)
    limit = max(1, min(int(limit), 1000))
    lines: list[str] = []
    if LOG_PATH.exists():
        try:
            lines = LOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            lines = []
    return {
        "pid": os.getpid(),
        "events": EVENTS[-limit:],
        "lines": lines[-limit:],
    }


@app.post("/api/shutdown")
async def shutdown(request: Request):
    if not _is_local(request.client):
        raise HTTPException(status_code=403, detail="仅本机可以关闭服务")
    if uvicorn_server is not None:
        await emit_event("service", "收到关闭指令，服务正在停止")
        uvicorn_server.should_exit = True
        return {"ok": True, "mode": "graceful"}
    return {"ok": False, "mode": "unavailable"}


@app.get("/api/icon")
async def app_icon(request: Request, path: str = ""):
    _require_api(request)
    target = state.resolve_target(path)
    if not target or not Path(target).is_file():
        raise HTTPException(status_code=404, detail="文件不存在")
    icon = await asyncio.to_thread(extract_icon, target)
    if not icon:
        raise HTTPException(status_code=404, detail="没有可用图标")
    return Response(
        content=icon,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.get("/qr.svg")
async def qr_svg(request: Request):
    _require_page(request)
    port = state.get_config().get("port", 8765)
    url = f"http://{lan_ip()}:{port}/"
    qr = qrcode.QRCode(border=2, box_size=8, error_correction=qrcode.constants.ERROR_CORRECT_M)
    qr.add_data(url)
    qr.make(fit=True)
    image = qr.make_image(image_factory=SvgPathImage)
    buffer = io.BytesIO()
    image.save(buffer)
    return Response(content=buffer.getvalue(), media_type="image/svg+xml")


async def _handle_socket(websocket: WebSocket) -> None:
    token = websocket.cookies.get(auth.COOKIE_NAME)
    if not _is_local(websocket.client) and not auth.verify_token(token):
        await websocket.close(code=1008, reason="unauthorized")
        return
    global PHONE_CONNECTED
    conn: Connection | None = None
    is_phone = False
    try:
        client = str(websocket.query_params.get("client", "unknown"))[:40]
        is_phone = client == "phone" or client.startswith("phone-")
        is_preview = client == "preview" or client.startswith("preview-")
        conn = await manager.accept(websocket, client)
        if is_phone:
            await emit_event(
                "connection",
                "手机端已重新连接" if PHONE_CONNECTED else "手机端已连接",
            )
            PHONE_CONNECTED = True
            await broadcast_session()
        elif is_preview:
            await emit_event("connection", "电脑预览已连接（点击可直接测试）")
        await _send_hello(conn)
        while True:
            try:
                message = await asyncio.wait_for(websocket.receive_json(), timeout=15)
            except asyncio.TimeoutError:
                await websocket.close(code=1000, reason="idle timeout")
                break
            conn.touch()
            if not isinstance(message, dict):
                continue
            msg_type = message.get("type")
            if msg_type in {"hello", "ping"}:
                if msg_type == "hello":
                    await _send_hello(conn)
                else:
                    await manager.send(conn, {"type": "pong", "ts": message.get("ts")})
            elif msg_type == "action":
                await _handle_action(conn, message)
            else:
                await manager.send(conn, {"type": "error", "message": "未知消息类型"})
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        LOG.warning("WS loop error: %s", exc)
        await emit_event("error", f"WebSocket 连接异常：{exc}")
    finally:
        if conn:
            manager.disconnect(conn)
        if is_phone:
            PHONE_CONNECTED = any(
                source_of(item.client)[0] == "phone" for item in manager.connections
            )
            await emit_event("connection", "手机端连接断开")
            await broadcast_session()
        elif is_preview:
            await emit_event("connection", "电脑预览已断开")


async def _send_hello(conn: Connection) -> None:
    layout = state.get_layout()
    await manager.send(conn, {
        "type": "hello_ack",
        "revision": layout["revision"],
        "slots": layout["slots"],
        "locked": lock_watcher.locked,
        "stats": sampler.sample(),
    })


async def _handle_action(conn: Connection, message: dict[str, Any]) -> None:
    source_key, _ = source_of(conn.client)
    request_id = message.get("request_id")
    if not isinstance(request_id, str) or not request_id:
        await manager.send(conn, {
            "type": "action_result", "request_id": "", "ok": False,
            "message": "缺少 request_id", "reason": "bad_request", "source": source_key,
        })
        return
    slot_id = message.get("slot_id")
    layout = state.get_layout()
    slot = next((s for s in layout["slots"] if s.get("id") == slot_id), None)
    label = str(slot.get("label") or slot_id) if slot else str(slot_id)
    if not slot:
        await manager.send(conn, {
            "type": "action_result", "request_id": request_id, "ok": False,
            "message": "槽位不存在", "reason": "not_found", "source": source_key,
        })
        await _broadcast_activity(conn, "result", label, False, "槽位不存在", "not_found")
        return
    await _broadcast_activity(conn, "tap", label, None, "已收到点击，正在执行")
    result = await actions.execute(slot, state.get_config(), lambda: lock_watcher.locked or is_session_locked())
    if result.data and result.data.get("locked"):
        await lock_watcher.set_locked(True)
    await manager.send(conn, {
        "type": "action_result",
        "request_id": request_id,
        "ok": result.ok,
        "message": result.message,
        "reason": result.reason,
        "data": result.data,
        "source": source_key,
    })
    await _broadcast_activity(conn, "result", label, result.ok, result.message, result.reason)


async def _broadcast_activity(
    conn: Connection,
    phase: str,
    label: str,
    ok: bool | None,
    message: str,
    reason: str = "",
) -> None:
    source_key, source_label = source_of(conn.client)
    event = {
        "type": "activity",
        "phase": phase,
        "client": conn.client,
        "source": source_key,
        "sourceLabel": source_label,
        "label": label,
        "message": message,
        "ok": ok,
        "reason": reason,
        "at": datetime.now().strftime("%H:%M:%S"),
    }
    LOG.info("ACTIVITY %s source=%s client=%s slot=%s ok=%s message=%s",
             phase, source_key, conn.client, label, ok, message)
    await manager.broadcast(event)
    if phase == "tap":
        await emit_event("tap", f"{source_label}点击：{label}")
    elif ok:
        await emit_event("action_ok", f"{source_label}执行成功：{label} · {message}")
    else:
        await emit_event("action_fail", f"{source_label}执行失败：{label} · {message}")


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await _handle_socket(websocket)


if __name__ == "__main__":
    state.init_data()
    config = state.get_config()
    uvicorn_server = uvicorn.Server(uvicorn.Config(
        app,
        host=str(config.get("host") or "0.0.0.0"),
        port=int(config.get("port") or 8765),
        log_level="info",
        log_config=None,  # 保留本文件的 FileHandler，控制台和页面日志一致
    ))
    try:
        uvicorn_server.run()
    finally:
        reset_log_file()
