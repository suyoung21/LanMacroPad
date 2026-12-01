"""键盘快捷键解析：把 "ctrl+shift+f" 这类字符串换算成 Windows 虚拟键码。

只做解析与规范化，不依赖 win32，便于 state.py 在保存时复用同一套校验。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

# 修饰键（顺序即按下顺序，抬起时反序）
MODIFIER_VKS = {
    "ctrl": 0x11,
    "control": 0x11,
    "shift": 0x10,
    "alt": 0x12,
    "win": 0x5B,
    "windows": 0x5B,
    "meta": 0x5B,
    "cmd": 0x5B,
}

# 可以单独发送（不带主键）的修饰键：只有 Win，按一下等于打开开始菜单
SINGLE_MODIFIER_VKS = {0x5B}

MODIFIER_LABELS = {
    0x11: "Ctrl",
    0x10: "Shift",
    0x12: "Alt",
    0x5B: "Win",
}

# 命名键 → (虚拟键码, 显示名, 是否扩展键)
NAMED_KEYS: dict[str, tuple[int, str, bool]] = {
    "esc": (0x1B, "Esc", False),
    "escape": (0x1B, "Esc", False),
    "enter": (0x0D, "Enter", False),
    "return": (0x0D, "Enter", False),
    "tab": (0x09, "Tab", False),
    "space": (0x20, "Space", False),
    "backspace": (0x08, "Backspace", False),
    "delete": (0x2E, "Delete", True),
    "del": (0x2E, "Delete", True),
    "insert": (0x2D, "Insert", True),
    "ins": (0x2D, "Insert", True),
    "home": (0x24, "Home", True),
    "end": (0x23, "End", True),
    "pageup": (0x21, "PageUp", True),
    "pagedown": (0x22, "PageDown", True),
    "up": (0x26, "Up", True),
    "arrowup": (0x26, "Up", True),
    "down": (0x28, "Down", True),
    "arrowdown": (0x28, "Down", True),
    "left": (0x25, "Left", True),
    "arrowleft": (0x25, "Left", True),
    "right": (0x27, "Right", True),
    "arrowright": (0x27, "Right", True),
    "printscreen": (0x2C, "PrintScreen", True),
    "prtsc": (0x2C, "PrintScreen", True),
    "pause": (0x13, "Pause", False),
    "capslock": (0x14, "CapsLock", False),
    "numlock": (0x90, "NumLock", True),
    "scrolllock": (0x91, "ScrollLock", False),
    "apps": (0x5D, "Menu", True),
    "volumemute": (0xAD, "VolumeMute", True),
    "volumedown": (0xAE, "VolumeDown", True),
    "volumeup": (0xAF, "VolumeUp", True),
    "mediaplay": (0xB3, "MediaPlay", True),
    "medianext": (0xB0, "MediaNext", True),
    "mediaprev": (0xB1, "MediaPrev", True),
}
for _index in range(1, 25):
    NAMED_KEYS[f"f{_index}"] = (0x6F + _index, f"F{_index}", False)

# 需要带 KEYEVENTF_EXTENDEDKEY 的虚拟键：命名键表里的 + 左右 Win / 应用菜单键。
# windows_ctl 发送时统一查这里，避免主键和修饰键各写一套判断。
EXTENDED_VKS: frozenset[int] = frozenset(
    vk for vk, _, extended in NAMED_KEYS.values() if extended
) | {0x5B, 0x5D}


def is_extended(vk: int) -> bool:
    return vk in EXTENDED_VKS

# 组合键里允许出现的单字符：字母 / 数字 / 常见符号
_SINGLE_CHAR_VK = {
    ";": 0xBA, "=": 0xBB, ",": 0xBC, "-": 0xBD, ".": 0xBE, "/": 0xBF,
    "`": 0xC0, "[": 0xDB, "\\": 0xDC, "]": 0xDD, "'": 0xDE,
}
for _char in "abcdefghijklmnopqrstuvwxyz":
    _SINGLE_CHAR_VK[_char] = ord(_char.upper())
for _digit in "0123456789":
    _SINGLE_CHAR_VK[_digit] = ord(_digit)

DISPLAY_KEYS = {vk: label for vk, label, _ in NAMED_KEYS.values()}


@dataclass
class Hotkey:
    modifiers: list[int] = field(default_factory=list)
    key: int = 0
    extended: bool = False
    label: str = ""

    def describe(self) -> str:
        return " + ".join([MODIFIER_LABELS.get(vk, "?") for vk in self.modifiers] + [self.label])


class HotkeyError(ValueError):
    pass


def _split(combo: str) -> list[str]:
    # 允许 "ctrl+f" / "Ctrl + F" / "ctrl f"；但 "ctrl++" 这类不常见写法不支持。
    parts = [part for part in re.split(r"\s*[+]\s*|\s+", combo.strip()) if part]
    return parts


def parse(combo: str) -> Hotkey:
    """把组合键字符串解析成虚拟键码；不合法时抛 HotkeyError（消息可直接展示）。"""
    if not isinstance(combo, str) or not combo.strip():
        raise HotkeyError("快捷键不能为空")
    if len(combo) > 64:
        raise HotkeyError("快捷键过长")
    parts = _split(combo)
    if not parts:
        raise HotkeyError("快捷键不能为空")

    modifiers: list[int] = []
    for part in parts[:-1]:
        key = part.strip().lower()
        vk = MODIFIER_VKS.get(key)
        if vk is None:
            raise HotkeyError(f"「{part}」不是修饰键，修饰键只能用 Ctrl / Shift / Alt / Win")
        if vk not in modifiers:
            modifiers.append(vk)

    last = parts[-1].strip()
    lowered = last.lower()
    if lowered in MODIFIER_VKS:
        vk = MODIFIER_VKS[lowered]
        # 单独一个 Win 键是合法动作（打开开始菜单）；其它修饰键单独发没有意义
        if len(parts) == 1 and vk in SINGLE_MODIFIER_VKS:
            return Hotkey(
                modifiers=[], key=vk, extended=vk in EXTENDED_VKS,
                label=MODIFIER_LABELS[vk],
            )
        raise HotkeyError("组合键需要一个非修饰键，例如 Ctrl + F；只发 Win 键请直接写 Win")
    if lowered in NAMED_KEYS:
        vk, label, extended = NAMED_KEYS[lowered]
    elif len(lowered) == 1 and lowered in _SINGLE_CHAR_VK:
        vk = _SINGLE_CHAR_VK[lowered]
        label = lowered.upper() if lowered.isalpha() else lowered
        extended = False
    else:
        raise HotkeyError(f"不认识的按键「{last}」")
    if vk in modifiers:
        raise HotkeyError("组合键需要一个非修饰键，例如 Ctrl + F")
    # 语义顺序固定为 Ctrl → Shift → Alt → Win，避免同一组合出现两种写法
    order = {0x11: 0, 0x10: 1, 0x12: 2, 0x5B: 3}
    modifiers.sort(key=lambda item: order.get(item, 9))
    return Hotkey(modifiers=modifiers, key=vk, extended=extended, label=label)


def normalize(combo: str) -> str:
    """保存前统一成 "Ctrl + Shift + F" 这种展示形式，便于前端回填与判重。"""
    return parse(combo).describe()
