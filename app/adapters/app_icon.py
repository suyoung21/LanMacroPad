"""从本机可执行文件提取 Windows 图标，输出 PNG；失败返回 None 由前端回退文字图标。"""

from __future__ import annotations

import io
import sys
from typing import Final

from PIL import Image

from ..state import normalize_path

IS_WINDOWS: Final = sys.platform == "win32"
_CACHE: dict[str, bytes | None] = {}


def extract_icon(path: str, size: int = 64) -> bytes | None:
    key = normalize_path(path)
    if key in _CACHE:
        return _CACHE[key]

    result: bytes | None = None
    if IS_WINDOWS:
        try:
            import win32gui
            import win32ui

            large, small = win32gui.ExtractIconEx(key, 0)
            handles = [*large, *small]
            hicon = large[0] if large else (small[0] if small else None)
            hbm = 0
            if hicon:
                info = win32gui.GetIconInfo(hicon)
                hbm = info[4] or info[3]
                if hbm:
                    bitmap = win32ui.CreateBitmapFromHandle(hbm)
                    bitmap_info = bitmap.GetInfo()
                    bits = bitmap.GetBitmapBits(True)
                    image = Image.frombuffer(
                        "RGBA",
                        (bitmap_info["bmWidth"], bitmap_info["bmHeight"]),
                        bits,
                        "raw",
                        "BGRA",
                        0,
                        1,
                    ).convert("RGBA")
                    image.thumbnail((size, size), Image.Resampling.LANCZOS)
                    buffer = io.BytesIO()
                    image.save(buffer, format="PNG")
                    result = buffer.getvalue()
        except Exception:
            result = None
        finally:
            for handle in locals().get("handles", []):
                try:
                    win32gui.DestroyIcon(handle)
                except Exception:
                    pass
            if locals().get("hbm"):
                try:
                    win32gui.DeleteObject(hbm)
                except Exception:
                    pass

    _CACHE[key] = result
    return result
