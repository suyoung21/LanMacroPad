"""Windows 锁屏检测：1s 轮询，状态翻转时由回调广播。

进程必须运行在用户登录的交互会话。SYSTEM / Session 0 下检测无效。
"""

from __future__ import annotations

import asyncio
import ctypes
import logging
import sys
from ctypes import wintypes
from typing import Awaitable, Callable

import psutil

log = logging.getLogger("lan-macro-pad.lock")

IS_WINDOWS = sys.platform == "win32"

if IS_WINDOWS:
    _user32 = ctypes.windll.user32
    _user32.OpenInputDesktop.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    _user32.OpenInputDesktop.restype = wintypes.HANDLE
    _user32.CloseDesktop.argtypes = [wintypes.HANDLE]
    _user32.CloseDesktop.restype = wintypes.BOOL
    _user32.GetUserObjectInformationW.argtypes = [
        wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p,
        wintypes.DWORD, ctypes.POINTER(wintypes.DWORD),
    ]
    _user32.GetUserObjectInformationW.restype = wintypes.BOOL


def _logonui_running() -> bool:
    try:
        return any(
            (p.info.get("name") or "").lower() == "logonui.exe"
            for p in psutil.process_iter(["name"])
        )
    except (psutil.Error, OSError):
        return False


def is_session_locked() -> bool:
    """主方案：输入桌面名为 Winlogon 即锁屏；失败时降级查 LogonUI.exe。"""
    if not IS_WINDOWS:
        return False
    hdesk = _user32.OpenInputDesktop(0, False, 0x0001)
    if not hdesk:
        return _logonui_running()
    try:
        buf = ctypes.create_unicode_buffer(256)
        needed = wintypes.DWORD()
        if not _user32.GetUserObjectInformationW(hdesk, 2, buf, ctypes.sizeof(buf), ctypes.byref(needed)):
            return _logonui_running()
        return buf.value.lower() == "winlogon"
    finally:
        _user32.CloseDesktop(hdesk)


def lock_workstation() -> None:
    if IS_WINDOWS:
        ctypes.windll.user32.LockWorkStation()


class LockWatcher:
    def __init__(self, on_change: Callable[[bool], Awaitable[None]] | None = None) -> None:
        self.locked = is_session_locked()
        self.on_change = on_change
        self._task: asyncio.Task | None = None

    async def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._run(), name="lock-watcher")

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def set_locked(self, value: bool, notify: bool = True) -> None:
        changed = self.locked != value
        self.locked = value
        if changed and notify and self.on_change:
            await self.on_change(value)

    async def _run(self) -> None:
        while True:
            try:
                detected = await asyncio.to_thread(is_session_locked)
                await self.set_locked(detected)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                log.warning("lock check failed: %s", exc)
            await asyncio.sleep(1)
