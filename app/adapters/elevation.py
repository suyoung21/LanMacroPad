"""进程完整性级别（IL）与提权状态探测。

只读，不产生任何副作用。用于在发送模拟按键前判断 UIPI 会不会把事件丢掉：
前台窗口的完整性级别高于本服务时，Windows 会静默丢弃 SendInput 注入的按键。

设计原则：探测失败一律降级成「未知」（available=False），绝不抛异常、绝不阻断发送。
真正的成败仍由 SendInput 的返回值决定，这里只负责给用户一句能看懂的原因。
"""

from __future__ import annotations

import ctypes
import logging
import os
import sys
from ctypes import wintypes
from dataclasses import dataclass

log = logging.getLogger("lan-macro-pad.elevation")

IS_WINDOWS = sys.platform == "win32"

PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
TOKEN_QUERY = 0x0008
TOKEN_ELEVATION = 20
TOKEN_INTEGRITY_LEVEL = 25
ERROR_INSUFFICIENT_BUFFER = 122

INTEGRITY_LABELS = {
    0x0000: "不受信任",
    0x1000: "低",
    0x2000: "中",
    0x3000: "高",
    0x4000: "系统",
}


class _SID_AND_ATTRIBUTES(ctypes.Structure):
    _fields_ = [
        ("Sid", ctypes.c_void_p),
        ("Attributes", wintypes.DWORD),
    ]


class _TOKEN_MANDATORY_LABEL(ctypes.Structure):
    _fields_ = [("Label", _SID_AND_ATTRIBUTES)]


@dataclass(frozen=True)
class Integrity:
    pid: int = 0
    process: str = ""
    level: int = 0          # SID 最后一个 sub-authority，如 0x2000
    label: str = "未知"
    elevated: bool = False
    available: bool = False  # 探测是否真的成功


def _kernel32():
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcessToken.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE),
    ]
    kernel32.OpenProcessToken.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    return kernel32


def _user32():
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.GetWindowThreadProcessId.argtypes = [
        wintypes.HWND, ctypes.POINTER(wintypes.DWORD),
    ]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    return user32


def _advapi32():
    advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
    advapi32.GetTokenInformation.argtypes = [
        wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p,
        wintypes.DWORD, ctypes.POINTER(wintypes.DWORD),
    ]
    advapi32.GetTokenInformation.restype = wintypes.BOOL
    advapi32.GetSidSubAuthorityCount.argtypes = [ctypes.c_void_p]
    advapi32.GetSidSubAuthorityCount.restype = ctypes.POINTER(ctypes.c_ubyte)
    advapi32.GetSidSubAuthority.argtypes = [ctypes.c_void_p, wintypes.DWORD]
    advapi32.GetSidSubAuthority.restype = ctypes.POINTER(wintypes.DWORD)
    return advapi32


if IS_WINDOWS:
    _K32 = _kernel32()
    _USER32 = _user32()
    _ADV = _advapi32()
else:  # pragma: no cover - 只在 Windows 上有意义
    _K32 = _USER32 = _ADV = None


def _process_name(pid: int) -> str:
    try:
        import psutil

        return psutil.Process(pid).name()
    except Exception:
        return ""


def _token_elevated(token) -> bool:
    value = wintypes.DWORD(0)
    size = wintypes.DWORD(ctypes.sizeof(value))
    ok = _ADV.GetTokenInformation(
        token, TOKEN_ELEVATION, ctypes.byref(value), size, ctypes.byref(size)
    )
    return bool(ok and value.value)


def _token_integrity(token) -> int:
    size = wintypes.DWORD(0)
    # 第一次调用只为拿到所需缓冲区长度（必然返回 ERROR_INSUFFICIENT_BUFFER）
    _ADV.GetTokenInformation(token, TOKEN_INTEGRITY_LEVEL, None, 0, ctypes.byref(size))
    if ctypes.get_last_error() != ERROR_INSUFFICIENT_BUFFER or not size.value:
        return 0
    buffer = ctypes.create_string_buffer(size.value)
    if not _ADV.GetTokenInformation(
        token, TOKEN_INTEGRITY_LEVEL, buffer, size, ctypes.byref(size)
    ):
        return 0
    label = ctypes.cast(buffer, ctypes.POINTER(_TOKEN_MANDATORY_LABEL)).contents
    count = _ADV.GetSidSubAuthorityCount(label.Label.Sid)
    if not count or not count.contents.value:
        return 0
    rid = _ADV.GetSidSubAuthority(label.Label.Sid, count.contents.value - 1)
    return int(rid.contents.value) if rid else 0


def _inspect(handle, pid: int) -> Integrity:
    token = wintypes.HANDLE()
    if not _K32.OpenProcessToken(handle, TOKEN_QUERY, ctypes.byref(token)):
        return Integrity(pid=pid, process=_process_name(pid))
    try:
        level = _token_integrity(token)
        return Integrity(
            pid=pid,
            process=_process_name(pid),
            level=level,
            label=INTEGRITY_LABELS.get(level, f"0x{level:X}"),
            elevated=_token_elevated(token),
            available=level != 0,
        )
    except Exception:
        log.debug("token inspect failed: pid=%s", pid, exc_info=True)
        return Integrity(pid=pid, process=_process_name(pid))
    finally:
        _K32.CloseHandle(token)


def self_integrity() -> Integrity:
    """本服务自身进程。"""
    if not IS_WINDOWS:
        return Integrity()
    try:
        return _inspect(_K32.GetCurrentProcess(), os.getpid())
    except Exception:
        log.debug("self integrity failed", exc_info=True)
        return Integrity(pid=os.getpid())


def foreground_integrity() -> Integrity | None:
    """当前前台窗口所属进程；没有前台窗口（锁屏 / UAC 安全桌面）时返回 None。"""
    if not IS_WINDOWS:
        return None
    try:
        hwnd = _USER32.GetForegroundWindow()
        if not hwnd:
            return None
        pid = wintypes.DWORD(0)
        _USER32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not pid.value:
            return None
        # 0x1000 允许普通权限进程读取高完整性进程的只读元数据
        handle = _K32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
        if not handle:
            return Integrity(pid=pid.value, process=_process_name(pid.value))
        try:
            return _inspect(handle, pid.value)
        finally:
            _K32.CloseHandle(handle)
    except Exception:
        log.debug("foreground integrity failed", exc_info=True)
        return None


def is_blocked(me: Integrity, foreground: Integrity | None) -> bool:
    """前台进程的完整性级别严格高于本服务时，UIPI 会丢弃模拟按键。"""
    if not me.available or foreground is None or not foreground.available:
        return False
    return foreground.level > me.level


def uipi_message(foreground: Integrity | None = None, me: Integrity | None = None) -> str:
    foreground = foreground or Integrity()
    me = me or self_integrity()
    which = f"（{foreground.process}，{foreground.label}完整性）" if foreground.process else ""
    return (
        f"当前前台窗口{which}的权限高于本服务，Windows 会丢弃模拟按键。"
        f"请以管理员身份重新启动本服务，或先把焦点切到普通窗口再点。"
    )


def summary() -> str:
    """一行环境快照，写进日志：谁在跑服务、当前前台是谁、快捷键会不会被拦。"""
    if not IS_WINDOWS:
        return "运行环境：非 Windows 系统，按键与音量类动作不可用"
    me = self_integrity()
    if not me.available:
        return f"运行环境：服务进程 {os.getpid()} 权限探测失败（不影响普通动作）"
    text = (
        f"服务进程 {me.pid}（{'管理员' if me.elevated else '普通用户'}，"
        f"{me.label}完整性）"
    )
    foreground = foreground_integrity()
    if foreground is None:
        text += "；当前没有前台窗口"
    elif not foreground.available:
        text += "；当前前台进程权限读不到"
    else:
        text += (
            f"；当前前台 {foreground.process or '未知程序'}"
            f"（{'管理员' if foreground.elevated else '普通用户'}，{foreground.label}完整性）"
        )
    if is_blocked(me, foreground):
        text += "｜注意：前台权限高于服务，快捷键类动作会被 Windows 拦截"
    return text
