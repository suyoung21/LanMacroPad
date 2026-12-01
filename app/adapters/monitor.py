"""CPU / 内存 / GPU 采样。

GPU 优先用 NVML；没有 NVIDIA 驱动库时回退到 Windows「GPU Engine」性能计数器
（AMD / Intel / NVIDIA 都可用）。所有异常都被吞掉，只返回不可用状态。
"""

from __future__ import annotations

import logging
import re

import psutil

log = logging.getLogger("lan-macro-pad.monitor")

_LUID_RE = re.compile(r"luid_0x[0-9a-f]+_0x([0-9a-f]+)", re.I)
_ENGINE_TYPES = ("engtype_3d", "engtype_copy", "engtype_compute")


class _PdhGpuSampler:
    """用 Windows PDH 计数器按 GPU 适配器汇总利用率。"""

    def __init__(self) -> None:
        import win32pdh

        self.pdh = win32pdh
        wildcard = win32pdh.MakeCounterPath(
            (None, "GPU Engine", "*", None, 0, "Utilization Percentage")
        )
        self.query = win32pdh.OpenQuery()
        self.items: list[tuple[str, object]] = []
        try:
            for path in win32pdh.ExpandCounterPath(wildcard):
                lower = path.lower()
                if not any(kind in lower for kind in _ENGINE_TYPES):
                    continue
                try:
                    self.items.append((path, win32pdh.AddCounter(self.query, path)))
                except Exception:
                    continue
            if not self.items:
                raise RuntimeError("GPU Engine 计数器为空")
            # 预热一次，让下一次 CollectQueryData 给出真正的采样间隔值。
            try:
                win32pdh.CollectQueryData(self.query)
            except Exception:
                pass
        except Exception:
            self.close()
            raise

    def close(self) -> None:
        try:
            if getattr(self, "query", None):
                self.pdh.CloseQuery(self.query)
                self.query = None
        except Exception:
            pass

    def sample(self) -> float | None:
        try:
            self.pdh.CollectQueryData(self.query)
        except Exception as exc:
            log.debug("GPU PDH collect failed: %s", exc)
            return None
        totals: dict[str, float] = {}
        valid = 0
        for path, handle in self.items:
            try:
                _, value = self.pdh.GetFormattedCounterValue(handle, self.pdh.PDH_FMT_DOUBLE)
                value = float(value)
            except Exception:
                continue  # 进程退出后其实例会消失，忽略即可。
            valid += 1
            match = _LUID_RE.search(path)
            key = match.group(1) if match else "gpu"
            totals[key] = totals.get(key, 0.0) + max(0.0, value)
        if not valid or not totals:
            return None
        # 多显卡时取当前最忙的一块，避免把两块卡的占用率相加超过 100%。
        return round(min(100.0, max(totals.values())))


class MonitorSampler:
    def __init__(self) -> None:
        self.nvml = None
        try:
            from pynvml import (
                nvmlDeviceGetCount,
                nvmlDeviceGetTemperature,
                nvmlDeviceGetUtilizationRates,
                nvmlInit,
                nvmlShutdown,
            )
            nvmlInit()
            self.nvml = {
                "count": nvmlDeviceGetCount,
                "temp": nvmlDeviceGetTemperature,
                "util": nvmlDeviceGetUtilizationRates,
                "shutdown": nvmlShutdown,
                "temp_sensor": 0,
            }
        except Exception as exc:
            log.info("NVML unavailable: %s", exc)
            self.nvml = None

        self.pdh: _PdhGpuSampler | None = None
        if self.nvml is None:
            try:
                self.pdh = _PdhGpuSampler()
                log.info("GPU 采样回退到 Windows GPU Engine 性能计数器")
            except Exception as exc:
                log.info("GPU Engine counter unavailable: %s", exc)
                self.pdh = None

        psutil.cpu_percent(interval=None)

    def close(self) -> None:
        if self.nvml:
            try:
                self.nvml["shutdown"]()
            except Exception:
                pass
        if self.pdh:
            self.pdh.close()

    def _nvml_sample(self) -> tuple[int | None, int | None]:
        from pynvml import nvmlDeviceGetHandleByIndex

        count = int(self.nvml["count"]())
        if count < 1:
            return None, None
        handle = nvmlDeviceGetHandleByIndex(0)
        util = round(float(self.nvml["util"](handle).gpu))
        temp = int(self.nvml["temp"](handle, self.nvml["temp_sensor"]))
        return util, temp

    def sample(self) -> dict[str, object]:
        stats: dict[str, object] = {
            "cpu": 0,
            "mem": 0,
            "gpu": None,
            "gpu_temp": None,
            "gpu_available": False,
        }
        try:
            stats["cpu"] = round(psutil.cpu_percent(interval=None))
            stats["mem"] = round(psutil.virtual_memory().percent)
        except Exception as exc:
            log.warning("psutil sample failed: %s", exc)

        try:
            if self.nvml:
                gpu, temp = self._nvml_sample()
            elif self.pdh:
                gpu, temp = self.pdh.sample(), None
            else:
                gpu, temp = None, None
        except Exception as exc:
            log.info("GPU sample failed: %s", exc)
            gpu, temp = None, None

        if gpu is not None:
            stats["gpu"] = gpu
            stats["gpu_available"] = True
        if temp is not None:
            stats["gpu_temp"] = temp
        return stats
