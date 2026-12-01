"""本机动作适配器：进程、窗口、锁屏、音量、亮度。动作仅来自 /admin 保存的布局。"""

from __future__ import annotations

import ctypes
import logging
import os
import shlex
import shutil
import subprocess
import sys
import time
from ctypes import wintypes
from pathlib import Path

from .. import hotkey
from ..state import resolve_target
from . import elevation

log = logging.getLogger("lan-macro-pad.windows_ctl")

IS_WINDOWS = sys.platform == "win32"

def _windowless_python() -> str:
    """尽量拿到同目录的 pythonw.exe（无控制台窗口）；拿不到就退回当前解释器。"""
    exe = Path(sys.executable)
    if exe.name.lower() == "python.exe":
        candidate = exe.with_name("pythonw.exe")
        if candidate.exists():
            return str(candidate)
    return str(exe)


_INTERPRETERS = {
    "python": [sys.executable],
    "pythonw": [_windowless_python()],
    "python3": [sys.executable],
    "powershell": ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"],
    "cmd": ["cmd.exe", "/c"],
}


def _shortcut_target(path: str) -> tuple[str, list[str], str | None] | None:
    """解析 .lnk：返回（真实目标, 快捷方式自带参数, 起始位置）；解析不了返回 None。

    直接 CreateProcess 一个 .lnk 会得到 WinError 193（不是有效的 Win32 程序），
    而「选择文件」最容易选中桌面快捷方式，所以这里必须拆开。
    """
    try:
        import win32com.client

        link = win32com.client.Dispatch("WScript.Shell").CreateShortcut(path)
        target = str(getattr(link, "TargetPath", "") or "")
        if not target:
            return None
        raw_args = str(getattr(link, "Arguments", "") or "")
        args = [tok.strip('"') for tok in shlex.split(raw_args, posix=False)] if raw_args else []
        cwd = str(getattr(link, "WorkingDirectory", "") or "") or None
        return target, args, cwd
    except Exception:
        log.debug("解析快捷方式失败：%s", path, exc_info=True)
        return None


_SHELL_FALLBACK = {
    193: "不是可执行的 Win32 程序",      # ERROR_BAD_EXE_FORMAT，例如 .lnk / 文档 / 32/64 位不符
    740: "程序要求管理员权限",          # ERROR_ELEVATION_REQUIRED
    1155: "系统里没有关联的打开方式",    # ERROR_NO_ASSOCIATION
}


def _launch_via_shell(target: str, args: list[str], cwd: str | None, cause: OSError) -> str:
    """CreateProcess 走不通时改用 ShellExecute：能处理提权清单、文件关联和 UWP 代理。"""
    code = getattr(cause, "winerror", None)
    if code not in _SHELL_FALLBACK or not hasattr(os, "startfile"):
        detail = f"（{_SHELL_FALLBACK[code]}）" if code in _SHELL_FALLBACK else f"（{cause}）"
        raise OSError(f"启动失败：{target}{detail}") from cause
    try:
        os.startfile(target, "open", subprocess.list2cmdline(args), cwd)
    except OSError as exc:
        hint = _SHELL_FALLBACK.get(getattr(exc, "winerror", None), "")
        detail = f"（{hint}）" if hint else f"（{exc}）"
        raise OSError(f"启动失败：{target}{detail}") from exc
    name = os.path.basename(target)
    if code == 740:
        return f"已请求启动 {name}，请在电脑上确认「用户账户控制」弹窗"
    if code == 193:
        return f"已交由系统打开 {name}"
    return f"已启动 {name}"


def launch_exe(path: str, args: list[str] | None = None, cwd: str | None = None) -> str:
    target = resolve_target(path)
    if not target or not os.path.isfile(target):
        raise FileNotFoundError(f"文件不存在：{target or path}")
    extra = [str(item) for item in (args or [])]
    workdir = cwd or None
    if target.lower().endswith(".lnk"):
        resolved = _shortcut_target(target)
        if resolved:
            shortcut_exe, shortcut_args, shortcut_cwd = resolved
            target = resolve_target(shortcut_exe) or shortcut_exe
            extra = [*shortcut_args, *extra]
            workdir = workdir or shortcut_cwd
        if not os.path.isfile(target):
            raise FileNotFoundError(f"快捷方式指向的程序不存在：{target}")
    workdir = workdir or os.path.dirname(target)
    try:
        subprocess.Popen([target, *extra], cwd=workdir, shell=False, close_fds=True)
    except OSError as exc:
        return _launch_via_shell(target, extra, workdir, exc)
    return f"已启动 {os.path.basename(target)}"


def run_script(path: str, interpreter: str | None = None, args: list[str] | None = None) -> str:
    target = resolve_target(path)
    if not target or not os.path.isfile(target):
        raise FileNotFoundError(f"脚本不存在：{target or path}")
    key = (interpreter or "pythonw").lower()
    prefix = _INTERPRETERS.get(key)
    if not prefix:
        raise ValueError("不支持的解释器")
    if not IS_WINDOWS and key == "pythonw":
        prefix = [sys.executable]
    subprocess.Popen([*prefix, target, *(args or [])], shell=False, close_fds=True)
    return f"已运行 {os.path.basename(target)}"


def _speaker():
    from pycaw.pycaw import AudioUtilities, IAudioEndpointVolume

    device = AudioUtilities.GetSpeakers()
    # pycaw 2026+ 返回 AudioDevice 包装对象；旧版返回可直接 Activate 的 COM 对象。
    if hasattr(device, "EndpointVolume"):
        return device.EndpointVolume
    from comtypes import CLSCTX_ALL
    interface = device.Activate(IAudioEndpointVolume._iid_, CLSCTX_ALL, None)
    return interface.QueryInterface(IAudioEndpointVolume)


def _com_guard():
    """每个工作线程独立初始化 COM，退出时释放，避免 pythonw 下 0x80040154。"""
    import pythoncom

    initialized = False
    try:
        pythoncom.CoInitialize()
        initialized = True
    except Exception:
        pass
    return initialized


def get_volume() -> int | None:
    if not IS_WINDOWS:
        return None
    initialized = _com_guard()
    try:
        return round(float(_speaker().GetMasterVolumeLevelScalar()) * 100)
    finally:
        if initialized:
            import pythoncom
            pythoncom.CoUninitialize()


def volume_set(level: float) -> int | None:
    if not IS_WINDOWS:
        return None
    value = max(0.0, min(100.0, float(level))) / 100.0
    initialized = _com_guard()
    try:
        speaker = _speaker()
        speaker.SetMasterVolumeLevelScalar(value, None)
        return round(value * 100)
    finally:
        if initialized:
            import pythoncom
            pythoncom.CoUninitialize()


def volume_step(delta: float) -> int | None:
    current = get_volume()
    if current is None:
        return None
    return volume_set(current + float(delta))


def volume_mute() -> int | None:
    if not IS_WINDOWS:
        return None
    initialized = _com_guard()
    try:
        speaker = _speaker()
        speaker.SetMute(0 if speaker.GetMute() else 1, None)
        return round(float(speaker.GetMasterVolumeLevelScalar()) * 100)
    finally:
        if initialized:
            import pythoncom
            pythoncom.CoUninitialize()


# ---------- 屏幕亮度 ----------
# 优先用 DDC/CI（Win10+ 内置 dxva2.dll，外接显示器需在 OSD 里开启 DDC/CI）；
# 失败时退回 WMI 的 WmiMonitorBrightnessMethods，主要覆盖笔记本内置屏幕。
class _PHYSICAL_MONITOR(ctypes.Structure):
    _fields_ = [
        ("handle", wintypes.HANDLE),
        ("description", wintypes.WCHAR * 128),
    ]


_MONITOR_ENUM_PROC = ctypes.WINFUNCTYPE(
    wintypes.BOOL, wintypes.HMONITOR, wintypes.HDC,
    ctypes.POINTER(wintypes.RECT), wintypes.LPARAM,
)


def _dxva2():
    dll = ctypes.WinDLL("dxva2.dll", use_last_error=True)
    dll.GetNumberOfPhysicalMonitorsFromHMONITOR.argtypes = [
        wintypes.HMONITOR, ctypes.POINTER(wintypes.DWORD),
    ]
    dll.GetNumberOfPhysicalMonitorsFromHMONITOR.restype = wintypes.BOOL
    dll.GetPhysicalMonitorsFromHMONITOR.argtypes = [
        wintypes.HMONITOR, wintypes.DWORD, ctypes.POINTER(_PHYSICAL_MONITOR),
    ]
    dll.GetPhysicalMonitorsFromHMONITOR.restype = wintypes.BOOL
    dll.GetMonitorBrightness.argtypes = [
        wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD),
        ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(wintypes.DWORD),
    ]
    dll.GetMonitorBrightness.restype = wintypes.BOOL
    dll.SetMonitorBrightness.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    dll.SetMonitorBrightness.restype = wintypes.BOOL
    dll.DestroyPhysicalMonitor.argtypes = [wintypes.HANDLE]
    dll.DestroyPhysicalMonitor.restype = wintypes.BOOL
    return dll


def _physical_monitors() -> list["_PHYSICAL_MONITOR"]:
    """列出物理显示器句柄；调用方用完必须 DestroyPhysicalMonitor。"""
    if not IS_WINDOWS:
        return []
    dll = _dxva2()
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.EnumDisplayMonitors.argtypes = [
        wintypes.HDC, ctypes.c_void_p, _MONITOR_ENUM_PROC, wintypes.LPARAM,
    ]
    user32.EnumDisplayMonitors.restype = wintypes.BOOL
    result: list[_PHYSICAL_MONITOR] = []

    def on_monitor(hmonitor, _hdc, _rect, _data):
        count = wintypes.DWORD()
        if not dll.GetNumberOfPhysicalMonitorsFromHMONITOR(hmonitor, ctypes.byref(count)):
            return True
        if not count.value:
            return True
        monitors = (_PHYSICAL_MONITOR * count.value)()
        if dll.GetPhysicalMonitorsFromHMONITOR(hmonitor, count.value, monitors):
            result.extend(monitors)
        return True

    callback = _MONITOR_ENUM_PROC(on_monitor)
    user32.EnumDisplayMonitors(None, None, callback, 0)
    return result


def _brightness_ddc(delta: int) -> int | None:
    """用 DDC/CI 调整第一台支持亮度调节的显示器，返回调整后的百分比。"""
    dll = _dxva2()
    monitors = _physical_monitors()
    if not monitors:
        return None
    result = None
    supported = False
    for monitor in monitors:
        try:
            minimum = wintypes.DWORD()
            current = wintypes.DWORD()
            maximum = wintypes.DWORD()
            if not dll.GetMonitorBrightness(
                monitor.handle, ctypes.byref(minimum),
                ctypes.byref(current), ctypes.byref(maximum),
            ):
                continue
            supported = True
            target = max(minimum.value, min(maximum.value, current.value + delta))
            if target != current.value and not dll.SetMonitorBrightness(monitor.handle, target):
                continue
            if result is None:
                result = target
        finally:
            dll.DestroyPhysicalMonitor(monitor.handle)
    return result if supported else None


def _run_powershell(script: str) -> str:
    exe = shutil.which("powershell.exe") or "powershell.exe"
    cmd = [
        exe, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-Command", script,
    ]
    completed = subprocess.run(
        cmd, capture_output=True, text=True, timeout=8,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if completed.returncode != 0:
        raise OSError(completed.stderr.strip() or "PowerShell 调用失败")
    return completed.stdout.strip()


def _wmi_brightness_get() -> int | None:
    script = (
        "$b = Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorBrightness "
        "-ErrorAction Stop | Select-Object -First 1; if ($b) { [int]$b.CurrentBrightness }"
    )
    text = _run_powershell(script)
    if not text:
        return None
    try:
        return max(0, min(100, int(text.splitlines()[0])))
    except ValueError:
        return None


def _wmi_brightness_set(value: int) -> bool:
    script = (
        "$m = Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorBrightnessMethods "
        "-ErrorAction Stop | Select-Object -First 1; "
        f"if ($m) {{ Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness "
        f"-Arguments @{{Brightness=[uint8]{int(value)}; Timeout=[uint32]0}} | Out-Null; 'ok' }}"
    )
    return "ok" in _run_powershell(script)


def _brightness_wmi(delta: int) -> int | None:
    current = _wmi_brightness_get()
    if current is None:
        return None
    target = max(0, min(100, current + delta))
    if target != current and not _wmi_brightness_set(target):
        return None
    after = _wmi_brightness_get()
    return after if after is not None else target


def get_brightness() -> int | None:
    """读取当前亮度百分比；不支持的机器返回 None。"""
    if not IS_WINDOWS:
        return None
    try:
        level = _brightness_ddc(0)
        if level is not None:
            return level
    except Exception:
        log.debug("DDC/CI 读取亮度失败，尝试 WMI", exc_info=True)
    try:
        return _wmi_brightness_get()
    except Exception:
        log.debug("WMI 读取亮度失败", exc_info=True)
        return None


def brightness_step(delta: float) -> int | None:
    """在当前亮度上增减，返回调整后的百分比；不支持时返回 None。"""
    if not IS_WINDOWS:
        return None
    step = max(-100, min(100, int(float(delta))))
    try:
        level = _brightness_ddc(step)
        if level is not None:
            return level
    except Exception:
        log.debug("DDC/CI 调整亮度失败，尝试 WMI", exc_info=True)
    try:
        return _brightness_wmi(step)
    except Exception:
        log.debug("WMI 调整亮度失败", exc_info=True)
        return None


class _MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG), ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD), ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_void_p),
    ]


class _KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD), ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_void_p),
    ]


class _HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", wintypes.DWORD),
        ("wParamL", wintypes.WORD), ("wParamH", wintypes.WORD),
    ]


class _INPUTUNION(ctypes.Union):
    _fields_ = [("mi", _MOUSEINPUT), ("ki", _KEYBDINPUT), ("hi", _HARDWAREINPUT)]


class _INPUT(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("u", _INPUTUNION)]


_INPUT_KEYBOARD = 1
_KEYEVENTF_KEYUP = 0x0002
_KEYEVENTF_EXTENDEDKEY = 0x0001

# 发出去的按键在 KBDLLHOOKSTRUCT.dwExtraInfo 里带这个标记，
# 将来若加 WH_KEYBOARD_LL 钩子，可以用它区分「自己发的」和真实输入。
_INJECT_TAG = 0x4C4D5001
_USE_EXTRA_INFO = True      # 极少数反作弊程序对非零 dwExtraInfo 敏感，需要时关掉
_UIPI_GATE = True           # 发送前的权限预检；误报时关掉
_SPLIT_SEND = False         # True = 所有组合键都分批发并按住主键（救按帧轮询的程序）

_WIN_VKS = (0x5B, 0x5D)
_PRE_DELAY = 0.02           # 发键前让上一条输入先落地
_KEY_HOLD = 0.012           # 分批发时主键按住时长
_WIN_READY_MS = 120         # 等待 Win 被系统确认按下的上限
_POLL_INTERVAL = 0.005


def _user32():
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    # 不声明 argtypes 时 64 位下第二个参数可能被当成 int 截断，use_last_error 也拿不到错误码
    user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(_INPUT), ctypes.c_int]
    user32.SendInput.restype = wintypes.UINT
    user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
    user32.GetAsyncKeyState.restype = wintypes.SHORT
    return user32


_USER32 = _user32() if IS_WINDOWS else None


def _key_event(vk: int, *, keyup: bool, extended: bool | None = None) -> "_INPUT":
    ext = hotkey.is_extended(vk) if extended is None else extended
    flags = 0
    if ext:
        flags |= _KEYEVENTF_EXTENDEDKEY
    if keyup:
        flags |= _KEYEVENTF_KEYUP
    tag = _INJECT_TAG if _USE_EXTRA_INFO else 0
    event = _INPUT(type=_INPUT_KEYBOARD)
    event.u.ki = _KEYBDINPUT(vk, 0, flags, 0, ctypes.c_void_p(tag))
    return event


def _explain_failure() -> str:
    code = ctypes.get_last_error()
    if code == 5:  # ERROR_ACCESS_DENIED
        return (
            "按键被 Windows 拦截：目标窗口的权限高于本服务。"
            "请以管理员身份重新启动本服务，或先把焦点切到普通窗口再点。"
        )
    return f"键盘事件发送失败（错误码 {code}），目标窗口可能以管理员权限运行。"


def _send_batch(events: list["_INPUT"]) -> None:
    """一次 SendInput 发出整串按键，避免系统热键看到「只按了一半」的状态。"""
    if not events:
        return
    buffer = (_INPUT * len(events))(*events)
    sent = _USER32.SendInput(len(events), buffer, ctypes.sizeof(_INPUT))
    if sent != len(events):
        raise OSError(_explain_failure())


def _wait_keys_down(vks: list[int], timeout_ms: int) -> bool:
    deadline = time.perf_counter() + timeout_ms / 1000
    while True:
        if all(_USER32.GetAsyncKeyState(vk) & 0x8000 for vk in vks):
            return True
        if time.perf_counter() >= deadline:
            return False
        time.sleep(_POLL_INTERVAL)


def _release(mods: list[int], key: int) -> None:
    """防卡键：把这次涉及的键全部抬起一次（重复 keyup 是幂等的）。"""
    _send_batch(
        [_key_event(key, keyup=True)]
        + [_key_event(vk, keyup=True) for vk in reversed(mods)]
    )


def _gate_uipi() -> None:
    """前台进程权限更高时提前失败，避免 SendInput 成功但事件被静默丢弃。"""
    if not _UIPI_GATE:
        return
    me = elevation.self_integrity()
    foreground = elevation.foreground_integrity()
    if elevation.is_blocked(me, foreground):
        raise PermissionError(elevation.uipi_message(foreground, me))


def send_hotkey(combo: str) -> str:
    """用 SendInput 模拟一次按键：普通组合键交给前台窗口，Win 类由系统外壳处理。"""
    if not IS_WINDOWS:
        raise RuntimeError("仅支持 Windows")
    parsed = hotkey.parse(combo)
    mods = list(parsed.modifiers)
    key = parsed.key

    _gate_uipi()
    try:
        _release(mods, key)  # 清掉上一轮可能残留的按下状态
    except OSError:
        log.debug("pre-release failed", exc_info=True)

    time.sleep(_PRE_DELAY)
    try:
        # Win 组合键要拆开：只有分两次调用才有机会确认 Win 真的按下了
        if _SPLIT_SEND or any(vk in _WIN_VKS for vk in mods) or key in _WIN_VKS:
            _send_batch([_key_event(vk, keyup=False) for vk in mods])
            if mods and not _wait_keys_down(mods, _WIN_READY_MS):
                # 慢机器上确认失败也照发，只留痕，不影响功能
                log.warning("修饰键未被立即确认按下：%s", parsed.describe())
            _send_batch([_key_event(key, keyup=False, extended=parsed.extended)])
            time.sleep(_KEY_HOLD)
            _send_batch([_key_event(key, keyup=True, extended=parsed.extended)])
        else:
            _send_batch(
                [_key_event(vk, keyup=False) for vk in mods]
                + [
                    _key_event(key, keyup=False, extended=parsed.extended),
                    _key_event(key, keyup=True, extended=parsed.extended),
                ]
                + [_key_event(vk, keyup=True) for vk in reversed(mods)]
            )
    finally:
        try:
            _release(mods, key)
        except OSError:
            log.exception("释放按键失败，可能有残留按下状态")
    return f"已发送快捷键 {parsed.describe()}"


def close_window(title_contains: str) -> str:
    if not IS_WINDOWS:
        raise RuntimeError("仅支持 Windows")
    import win32con
    import win32gui

    phrase = title_contains.lower()
    matches: list[int] = []

    def collect(hwnd: int, _: object) -> None:
        if not win32gui.IsWindowVisible(hwnd):
            return
        title = win32gui.GetWindowText(hwnd)
        if title and phrase in title.lower():
            matches.append(hwnd)

    win32gui.EnumWindows(collect, None)
    if not matches:
        raise LookupError(f"没有找到标题包含「{title_contains}」的窗口")
    for hwnd in matches[:10]:
        win32gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
    return f"已向 {len(matches[:10])} 个窗口发送关闭请求"
