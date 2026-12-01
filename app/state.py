"""JSON 状态层：默认文件生成、原子写、revision 冲突检测、布局校验。"""

from __future__ import annotations

import asyncio
import copy
import json
import os
import secrets
import shutil
import tempfile
from pathlib import Path
from typing import Any

from . import hotkey

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
CONFIG_PATH = DATA_DIR / "config.json"
LAYOUT_PATH = DATA_DIR / "layout.json"

COLS = 8

DEFAULT_CONFIG: dict[str, Any] = {
    "pair_code": "change-me-2026",
    "session_secret": "",
    "host": "0.0.0.0",
    "port": 8765,
    "volume_step": 5,
    "brightness_step": 10,
    "allowed_paths": [],
    "ui_lang": "zh",
}

DEFAULT_SLOTS: list[dict[str, Any]] = [
    {
        "id": "slot_clock",
        "kind": "clock",
        "row": 0, "col": 0, "row_span": 1, "col_span": 2,
        "label": "时间",
        "icon": "TIME",
        "confirm": False,
    },
    {
        "id": "slot_cpu",
        "kind": "monitor",
        "row": 0, "col": 2, "row_span": 1, "col_span": 2,
        "label": "CPU",
        "icon": "CPU",
        "metric": "cpu",
        "confirm": False,
    },
    {
        "id": "slot_mem",
        "kind": "monitor",
        "row": 0, "col": 4, "row_span": 1, "col_span": 2,
        "label": "内存",
        "icon": "MEM",
        "metric": "mem",
        "confirm": False,
    },
    {
        "id": "slot_gpu",
        "kind": "monitor",
        "row": 0, "col": 6, "row_span": 1, "col_span": 2,
        "label": "显卡",
        "icon": "GPU",
        "metric": "gpu",
        "confirm": False,
    },
    {
        "id": "slot_vol_down",
        "kind": "action",
        "row": 1, "col": 0, "row_span": 1, "col_span": 2,
        "label": "音量 −",
        "icon": "VOL-",
        "confirm": False,
        "action": {"type": "volume_step", "delta": -5},
    },
    {
        "id": "slot_vol_up",
        "kind": "action",
        "row": 1, "col": 2, "row_span": 1, "col_span": 2,
        "label": "音量 +",
        "icon": "VOL+",
        "confirm": False,
        "action": {"type": "volume_step", "delta": 5},
    },
    {
        "id": "slot_mute",
        "kind": "action",
        "row": 1, "col": 4, "row_span": 1, "col_span": 2,
        "label": "静音切换",
        "icon": "MUTE",
        "confirm": False,
        "action": {"type": "volume_mute"},
    },
    {
        "id": "slot_lock",
        "kind": "action",
        "row": 1, "col": 6, "row_span": 1, "col_span": 2,
        "label": "锁屏",
        "icon": "LOCK",
        "confirm": True,
        "action": {"type": "lock_screen"},
    },
]

DEFAULT_LAYOUT: dict[str, Any] = {"revision": 1, "slots": DEFAULT_SLOTS}

_lock = asyncio.Lock()
_config: dict[str, Any] = {}
_layout: dict[str, Any] = {}


class RevisionConflict(Exception):
    def __init__(self, current: int):
        super().__init__(f"revision conflict: current={current}")
        self.current = current


def _atomic_write(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_name, path)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _read_json(path: Path, default: dict[str, Any]) -> dict[str, Any]:
    if not path.exists():
        result = copy.deepcopy(default)
        _atomic_write(path, result)
        return result
    try:
        with path.open("r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            raise ValueError("root is not an object")
    except (OSError, ValueError, json.JSONDecodeError):
        result = copy.deepcopy(default)
        _atomic_write(path, result)
        return result
    merged = copy.deepcopy(default)
    merged.update(data)
    return merged


def init_data() -> None:
    global _config, _layout
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    _config = _read_json(CONFIG_PATH, DEFAULT_CONFIG)
    if not _config.get("session_secret"):
        _config["session_secret"] = secrets.token_urlsafe(32)
        _atomic_write(CONFIG_PATH, _config)
    _layout = _read_json(LAYOUT_PATH, DEFAULT_LAYOUT)
    if not isinstance(_layout.get("slots"), list):
        _layout = copy.deepcopy(DEFAULT_LAYOUT)
        _atomic_write(LAYOUT_PATH, _layout)


def get_config() -> dict[str, Any]:
    return copy.deepcopy(_config)


def get_layout() -> dict[str, Any]:
    return copy.deepcopy(_layout)


def strip_quotes(value: str) -> str:
    """去掉粘贴路径时常见的包裹引号与空白（"C:\\Program Files\\a.exe" 这种）。"""
    text = (value or "").strip()
    while len(text) >= 2 and text[0] == text[-1] and text[0] in {'"', "'"}:
        text = text[1:-1].strip()
    return text


def normalize_path(path: str) -> str:
    cleaned = strip_quotes(path)
    if not cleaned:
        return ""
    return os.path.abspath(os.path.expandvars(os.path.expanduser(cleaned)))


def _app_paths_lookup(name: str) -> str:
    """查注册表 App Paths：leaves 里只写了 chrome.exe / WeChat.exe 也能找到真身。"""
    if os.name != "nt" or not name:
        return ""
    try:
        import winreg
    except ImportError:  # pragma: no cover - 非 Windows
        return ""
    exe = name if name.lower().endswith(".exe") else f"{name}.exe"
    sub_keys = (
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths",
        r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths",
    )
    for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for sub in sub_keys:
            try:
                with winreg.OpenKey(root, f"{sub}\\{exe}") as key:
                    value, _ = winreg.QueryValueEx(key, "")
            except OSError:
                continue
            candidate = strip_quotes(str(value))
            if candidate and os.path.isfile(candidate):
                return os.path.abspath(candidate)
    return ""


def resolve_target(value: str) -> str:
    """把用户填的东西解析成真实文件路径。

    顺序：去引号 → 展开 %VAR%/~ → 已是文件就用 → 只写了文件名时查 PATH 与 App Paths。
    都找不到时，全路径原样返回（便于报错时看出问题），纯文件名也原样返回。
    """
    cleaned = strip_quotes(value)
    if not cleaned:
        return ""
    expanded = os.path.expandvars(os.path.expanduser(cleaned))
    absolute = os.path.abspath(expanded)
    if os.path.isfile(absolute):
        return absolute
    if os.path.dirname(expanded) == "":
        found = shutil.which(expanded)
        if found:
            return os.path.abspath(found)
        found = _app_paths_lookup(expanded)
        if found:
            return found
        return expanded  # 只有名字又查不到：保持原样，报错时能提示「请填完整路径」
    return absolute


def validate_layout(slots: Any) -> list[dict[str, Any]]:
    """布局是管理员写入的，但仍做严格校验，避免手滑写出无法执行的数据。"""
    if not isinstance(slots, list):
        raise ValueError("slots 必须是数组")
    result: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for index, raw in enumerate(slots):
        if not isinstance(raw, dict):
            raise ValueError(f"第 {index + 1} 个槽位不是对象")
        slot = copy.deepcopy(raw)
        slot_id = slot.get("id")
        if not isinstance(slot_id, str) or not slot_id.strip() or slot_id in seen_ids:
            raise ValueError(f"第 {index + 1} 个槽位 id 无效或重复")
        seen_ids.add(slot_id)
        kind = slot.get("kind")
        if kind not in {"action", "monitor", "clock"}:
            raise ValueError(f"槽位 {slot_id} 的 kind 无效")
        for key in ("row", "col", "row_span", "col_span"):
            value = slot.get(key)
            if not isinstance(value, int) or isinstance(value, bool) or value < 0:
                raise ValueError(f"槽位 {slot_id} 的 {key} 必须是非负整数")
        if slot["row_span"] < 1 or slot["col_span"] < 1:
            raise ValueError(f"槽位 {slot_id} 的跨度至少为 1")
        if slot["col"] + slot["col_span"] > COLS:
            raise ValueError(f"槽位 {slot_id} 超出 {COLS} 列网格")
        slot["row"] = int(slot["row"])
        slot["col"] = int(slot["col"])
        # 当前版本只支持左右调宽，高度固定为 1 行。
        slot["row_span"] = 1
        slot["col_span"] = int(slot["col_span"])
        slot["label"] = str(slot.get("label") or slot_id)[:80]
        slot["icon"] = str(slot.get("icon") or kind[:4].upper())[:16]
        slot["confirm"] = bool(slot.get("confirm", False))

        if kind == "monitor":
            if slot.get("metric") not in {"cpu", "mem", "gpu", "gpu_temp"}:
                raise ValueError(f"槽位 {slot_id} 的 metric 无效")
        elif kind == "clock":
            slot.pop("action", None)
        else:
            action = slot.get("action")
            if not isinstance(action, dict):
                raise ValueError(f"槽位 {slot_id} 缺少 action")
            validate_action(action, slot_id)
            slot["action"] = action
        result.append(slot)

    occupied: set[tuple[int, int]] = set()
    for slot in result:
        for r in range(slot["row"], slot["row"] + slot["row_span"]):
            for c in range(slot["col"], slot["col"] + slot["col_span"]):
                if (r, c) in occupied:
                    raise ValueError(f"槽位 {slot['id']} 与其他槽位重叠")
                occupied.add((r, c))
    return result


def validate_action(action: dict[str, Any], slot_id: str = "action") -> None:
    action_type = action.get("type")
    allowed_types = {
        "launch_exe", "run_script", "volume_set", "volume_step",
        "brightness_step", "volume_mute", "close_window", "lock_screen", "hotkey",
    }
    if action_type not in allowed_types:
        raise ValueError(f"槽位 {slot_id} 的 action.type 无效")
    if action_type in {"launch_exe", "run_script"}:
        path = action.get("path")
        if not isinstance(path, str) or not path.strip():
            raise ValueError(f"槽位 {slot_id} 缺少 path")
        args = action.get("args", [])
        if not isinstance(args, list) or any(not isinstance(a, str) for a in args):
            raise ValueError(f"槽位 {slot_id} 的 args 必须是字符串数组")
        # 保存时就把「只有文件名」「带引号」「含 %VAR%」的写法解析成绝对路径，
        # 免得执行时才因为在别的机器上找不到而失败。
        action["path"] = resolve_target(path) or path.strip()
        if action_type == "run_script" and action.get("interpreter") not in {
            None, "", "python", "pythonw", "python3", "powershell", "cmd",
        }:
            raise ValueError(f"槽位 {slot_id} 的 interpreter 不支持")
    elif action_type == "volume_set":
        level = action.get("level")
        if not isinstance(level, (int, float)) or isinstance(level, bool) or not 0 <= level <= 100:
            raise ValueError(f"槽位 {slot_id} 的 level 必须在 0-100")
    elif action_type in {"volume_step", "brightness_step"}:
        delta = action.get("delta")
        if not isinstance(delta, (int, float)) or isinstance(delta, bool) or not -100 <= delta <= 100:
            raise ValueError(f"槽位 {slot_id} 的 delta 必须在 -100-100")
    elif action_type == "close_window":
        phrase = action.get("title_contains")
        if not isinstance(phrase, str) or not phrase.strip():
            raise ValueError(f"槽位 {slot_id} 缺少 title_contains")
    elif action_type == "hotkey":
        # 保存时统一成 "Ctrl + F" 形式，避免同一组合出现多种写法
        try:
            action["combo"] = hotkey.normalize(str(action.get("combo") or ""))
        except hotkey.HotkeyError as exc:
            raise ValueError(f"槽位 {slot_id} 的快捷键无效：{exc}") from exc


async def update_layout(slots: Any, expected_revision: int | None = None) -> dict[str, Any]:
    validated = validate_layout(slots)
    async with _lock:
        global _layout
        current_revision = int(_layout.get("revision", 0))
        if expected_revision is not None and int(expected_revision) != current_revision:
            raise RevisionConflict(current_revision)
        _layout = {"revision": current_revision + 1, "slots": validated}
        _atomic_write(LAYOUT_PATH, _layout)
        return copy.deepcopy(_layout)


async def update_config(patch: dict[str, Any]) -> dict[str, Any]:
    async with _lock:
        global _config
        merged = copy.deepcopy(_config)
        merged.update(patch)
        _atomic_write(CONFIG_PATH, merged)
        _config = merged
        return copy.deepcopy(_config)
