/* 手机端与配置页共用的槽位渲染 / 8 列网格算法。
 * 用 IIFE 包住，避免把 COLS 等名字泄漏到全局，与 app.js / admin.js 的别名冲突。 */
(function () {
"use strict";

const COLS = 8;

/** 把槽位的 row/col/col_span 归一化成可直接写进 CSS 网格的值。 */
function slotRect(slot) {
  const item = slot || {};
  const span = Math.max(1, Math.min(COLS, Number(item.col_span) || 1));
  const col = Math.max(0, Math.min(COLS - span, Number(item.col) || 0));
  const row = Math.max(0, Number(item.row) || 0);
  return { row, col, span };
}

/** 目标区域是否空闲（忽略 ignoreId 指定的槽位自身）。 */
function isAreaFree(slots, row, col, span, ignoreId = null) {
  const targetSpan = Math.max(1, Number(span) || 1);
  const targetRow = Number(row) || 0;
  const targetCol = Number(col) || 0;
  for (const other of slots || []) {
    if (other.id === ignoreId) continue;
    const rect = slotRect(other);
    if (rect.row !== targetRow) continue;
    if (targetCol < rect.col + rect.span && rect.col < targetCol + targetSpan) return false;
  }
  return true;
}

/** 手机经局域网 HTTP 访问时不是 secure context，crypto.randomUUID 可能不存在。 */
function newRequestId(prefix = "r") {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 槽位视觉分类：时间 / 监控 / 系统控制 / 打开应用 / 执行脚本。 */
function slotCategory(slot) {
  if (slot.kind === "clock") return "time";
  if (slot.kind === "monitor") return "monitor";
  if (slot.kind !== "action") return "system";
  const action = slot.action || {};
  const type = action.type;
  if (type === "launch_exe") return "app";
  if (type === "run_script") return "script";
  return "system";
}

const METRIC_LABELS = {
  cpu: "%",
  mem: "%",
  gpu: "%",
  gpu_temp: "°C",
};

function formatMetric(metric, stats) {
  if (!stats) return "--";
  if (metric === "gpu" || metric === "gpu_temp") {
    if (!stats.gpu_available) return "N/A";
    const value = stats[metric];
    return value === null || value === undefined ? "N/A" : `${value}${METRIC_LABELS[metric]}`;
  }
  const value = stats[metric];
  return value === null || value === undefined ? "--" : `${value}${METRIC_LABELS[metric] || ""}`;
}

function makeSlotElement(slot, opts = {}) {
  const editable = Boolean(opts.editable);
  const el = document.createElement(editable ? "div" : "button");
  el.className = `slot slot-${slot.kind}${editable ? " slot-editable" : ""}`;
  el.dataset.id = slot.id;
  el.dataset.kind = slot.kind;
  el.dataset.cat = slotCategory(slot);
  el.classList.add("ripple-host");
  if (!editable) el.type = "button";

  // 位置只由 row/col 决定（编辑模式同样如此）：空位保持空白，其他槽位不自动补位。
  const rect = slotRect(slot);
  el.style.gridColumn = `${rect.col + 1} / span ${rect.span}`;
  el.style.gridRow = `${rect.row + 1} / span 1`;

  const icon = document.createElement("span");
  icon.className = "slot-icon";
  const fallbackIcon = String(slot.icon || "MP").slice(0, 8);
  const action = slot.action || {};
  const appPath = slot.kind === "action" && action.type === "launch_exe"
    ? action.path : null;
  if (appPath) {
    icon.classList.add("has-app-icon");
    const fallback = document.createElement("span");
    fallback.className = "icon-fallback";
    fallback.textContent = fallbackIcon;
    fallback.hidden = true;
    const img = document.createElement("img");
    img.className = "app-icon slot-app-icon";
    img.alt = "";
    img.loading = "lazy";
    img.src = `/api/icon?path=${encodeURIComponent(appPath)}`;
    img.addEventListener("error", () => {
      img.remove();
      fallback.hidden = false;
    }, { once: true });
    icon.append(fallback, img);
  } else {
    icon.textContent = fallbackIcon;
  }
  const label = document.createElement("span");
  label.className = "slot-label";
  label.textContent = String(slot.label || slot.id);
  const value = document.createElement("span");
  value.className = "slot-value";
  if (slot.kind === "monitor") {
    value.dataset.metric = slot.metric;
    value.textContent = "--";
  } else if (slot.kind === "clock") {
    value.dataset.clock = "1";
    value.textContent = "--:--:--";
  }

  el.append(icon, label, value);
  if (opts.onSlot) {
    el.addEventListener("click", () => opts.onSlot(slot, el));
  }
  return el;
}

function renderSlots(container, slots, opts = {}) {
  container.replaceChildren();
  container.style.setProperty("--grid-cols", String(COLS));
  for (const slot of slots || []) {
    container.appendChild(makeSlotElement(slot, opts));
  }
  updateClock(container);
  return container;
}

function updateStats(container, stats) {
  if (!container || !stats) return;
  for (const el of container.querySelectorAll("[data-metric]")) {
    el.textContent = formatMetric(el.dataset.metric, stats);
  }
}

function updateClock(container) {
  if (!container) return;
  const text = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  for (const el of container.querySelectorAll("[data-clock]")) {
    el.textContent = text;
  }
}

/* 经典脚本兼容：旧手机 WebView 不一定支持 ES module，显式挂到 window 上。 */
window.LampShared = {
  COLS: COLS,
  renderSlots: renderSlots,
  updateStats: updateStats,
  updateClock: updateClock,
  newRequestId: newRequestId,
  isAreaFree: isAreaFree,
  slotRect: slotRect,
  slotCategory: slotCategory,
  makeSlotElement: makeSlotElement,
};
})();
