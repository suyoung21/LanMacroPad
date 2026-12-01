"""动作分发：锁屏拦截 → 路径校验 → 工作线程执行 → 统一回执。"""

from __future__ import annotations

import asyncio
import logging
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from .adapters import windows_ctl
from .lock_state import lock_workstation
from .state import resolve_target

log = logging.getLogger("lan-macro-pad.actions")


@dataclass
class ActionResult:
    ok: bool
    message: str
    reason: str | None = None
    data: dict[str, Any] | None = None


def _check_target(action: dict[str, Any]) -> None:
    """不再要求手工登记白名单，只校验目标文件确实存在。"""
    if action.get("type") not in {"launch_exe", "run_script"}:
        return
    raw = str(action.get("path") or "")
    target = resolve_target(raw)
    if target and Path(target).is_file():
        return
    if not target:
        raise FileNotFoundError("没有填写程序或脚本路径")
    if os.path.dirname(target) == "":
        raise FileNotFoundError(
            f"找不到「{target}」：只填了文件名，请填写完整路径，或用「选择文件」自动查找"
        )
    raise FileNotFoundError(f"找不到文件：{target}")


def _execute_sync(
    action: dict[str, Any], volume_step_default: int, brightness_step_default: int,
) -> ActionResult:
    action_type = action["type"]
    try:
        # 再查一次路径：execute() 与真正执行之间可能隔了几毫秒，文件被删也不该炸线程
        _check_target(action)
        if action_type == "launch_exe":
            message = windows_ctl.launch_exe(
                str(action["path"]), list(action.get("args") or []), action.get("cwd"),
            )
        elif action_type == "run_script":
            message = windows_ctl.run_script(
                str(action["path"]), action.get("interpreter"), list(action.get("args") or []),
            )
        elif action_type == "volume_set":
            level = windows_ctl.volume_set(float(action["level"]))
            message = f"音量已设为 {level}%" if level is not None else "当前系统不支持音量控制"
        elif action_type == "volume_step":
            delta = float(action.get("delta", volume_step_default))
            level = windows_ctl.volume_step(delta)
            message = f"音量 {level}%" if level is not None else "当前系统不支持音量控制"
        elif action_type == "brightness_step":
            delta = float(action.get("delta", brightness_step_default))
            level = windows_ctl.brightness_step(delta)
            message = (f"亮度 {level}%" if level is not None
                       else "当前显示器不支持亮度调节（请开启 DDC/CI，或使用笔记本内置屏）")
        elif action_type == "volume_mute":
            level = windows_ctl.volume_mute()
            message = f"已切换静音，当前 {level}%" if level is not None else "已切换静音"
        elif action_type == "close_window":
            message = windows_ctl.close_window(str(action["title_contains"]))
        elif action_type == "hotkey":
            message = windows_ctl.send_hotkey(str(action["combo"]))
        elif action_type == "lock_screen":
            lock_workstation()
            return ActionResult(True, "已锁屏", data={"locked": True})
        else:
            return ActionResult(False, "不支持的动作类型", reason="bad_action")
        return ActionResult(True, message)
    except PermissionError as exc:
        return ActionResult(False, str(exc), reason="denied")
    except (LookupError, FileNotFoundError) as exc:
        return ActionResult(False, str(exc), reason="not_found")
    except Exception as exc:
        log.exception("action %s failed", action_type)
        return ActionResult(False, f"执行失败：{exc}", reason="error")


async def execute(
    slot: dict[str, Any],
    config: dict[str, Any],
    is_locked: Callable[[], bool],
) -> ActionResult:
    # 前端不可信：服务端必须再查一次锁屏状态。
    if is_locked():
        return ActionResult(False, "系统已锁定", reason="locked")
    action = slot.get("action")
    if not isinstance(action, dict):
        return ActionResult(False, "槽位没有配置动作", reason="bad_action")
    try:
        _check_target(action)
    except (FileNotFoundError, PermissionError) as exc:
        return ActionResult(False, str(exc), reason="not_found")
    return await asyncio.to_thread(
        _execute_sync, action,
        int(config.get("volume_step") or 5),
        int(config.get("brightness_step") or 10),
    )
