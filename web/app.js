/* 经典脚本写法：避免旧手机 WebView 不支持 ES module / 可选链 / 空值合并。 */
var LampShared = window.LampShared || {};
var COLS = LampShared.COLS || 8;
var renderSlots = LampShared.renderSlots;
var updateStats = LampShared.updateStats;
var updateClock = LampShared.updateClock;
var newRequestId = LampShared.newRequestId;
var isAreaFree = LampShared.isAreaFree;
var slotRect = LampShared.slotRect;

function closestOf(target, selector) {
  return target && typeof target.closest === "function" ? target.closest(selector) : null;
}
function cssId(value) {
  return String(value).replace(/["\\]/g, "\\$&");
}
function textOf(root, selector) {
  var child = root && root.querySelector ? root.querySelector(selector) : null;
  return child ? child.textContent : "";
}

const params = new URLSearchParams(location.search);
const preview = params.get("preview") === "1";
const editMode = preview && params.get("mode") === "edit";
const orientation = params.get("orientation") === "portrait" ? "portrait" : "landscape";
document.body.classList.add(`orient-${orientation}`);
if (editMode) document.body.classList.add("mode-edit");
if (preview) document.body.classList.add("is-preview");

function reportClientError(message) {
  try {
    fetch("/api/log/client", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      keepalive: true,
      body: JSON.stringify({
        message: String(message || "未知错误").slice(0, 500),
        source: preview ? "预览" : "手机",
      }),
    }).catch(() => {});
  } catch (err) { /* 日志失败不影响页面 */ }
}

window.addEventListener("error", function (event) {
  if (event.target !== window) return;
  reportClientError(`脚本错误：${event.message}（${event.filename || ""}:${event.lineno || ""}）`);
});
window.addEventListener("unhandledrejection", function (event) {
  const reason = event.reason;
  reportClientError(`未处理的异步错误：${reason && reason.message ? reason.message : reason}`);
});

const grid = document.getElementById("slots");
const canvasGrid = document.getElementById("canvas-grid");
const padShell = document.querySelector(".pad-shell");
const statusEl = document.getElementById("status");
const toolbarStatus = document.getElementById("toolbar-status");
const toolbar = document.getElementById("quick-toolbar");
const toolbarClose = document.getElementById("toolbar-close");
const toolbarRefresh = document.getElementById("toolbar-refresh");
const toastRegion = document.getElementById("toast-region");
const live = document.getElementById("live");
const confirmDialog = document.getElementById("confirm-dialog");
const confirmTitle = document.getElementById("confirm-title");
const confirmBody = document.getElementById("confirm-body");

const BACKOFF = [1, 2, 4, 8, 16, 30];
const PENDING = new Map();
const LAST_TAP = new Map();
let socket = null;
let pingTimer = null;
let retryIndex = 0;
let retryTimer = null;
let revision = -1;
let locked = false;
let confirmSlot = null;
let stats = null;
let selectedId = null;
let currentSlots = [];
let resizing = null;

function setStatus(kind, text) {
  const orbKind = kind === "online" ? "online"
    : (kind === "locked" || kind === "offline") ? "offline"
      : kind === "preview" ? "preview" : "connecting";
  statusEl.className = `status-orb ${orbKind} ripple-host`;
  statusEl.setAttribute("aria-label", text);
  statusEl.title = text;
  toolbarStatus.textContent = text;
}

function showToolbar() {
  toolbar.classList.add("is-open");
  toolbar.removeAttribute("inert");
  toolbar.setAttribute("aria-hidden", "false");
  statusEl.setAttribute("aria-expanded", "true");
}

function hideToolbar() {
  toolbar.classList.remove("is-open");
  toolbar.setAttribute("aria-hidden", "true");
  toolbar.setAttribute("inert", "");
  statusEl.setAttribute("aria-expanded", "false");
  statusEl.focus({ preventScroll: true });
}

statusEl.addEventListener("click", () => {
  if (toolbar.classList.contains("is-open")) hideToolbar();
  else showToolbar();
});
toolbarClose.addEventListener("click", hideToolbar);
toolbarRefresh.addEventListener("click", () => location.reload());
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && toolbar.classList.contains("is-open")) hideToolbar();
});

/** Material 风格水波纹：事件委托，动态生成的槽位无需重新绑定。 */
document.addEventListener("pointerdown", (event) => {
  const host = closestOf(event.target, ".ripple-host");
  if (!host || host.disabled || closestOf(event.target, ".slot-resize, .slot-delete")) return;
  const rect = host.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height) * 2;
  const wave = document.createElement("span");
  wave.className = "ripple";
  wave.style.inlineSize = `${size}px`;
  wave.style.blockSize = `${size}px`;
  wave.style.insetInlineStart = `${event.clientX - rect.left - size / 2}px`;
  wave.style.insetBlockStart = `${event.clientY - rect.top - size / 2}px`;
  host.appendChild(wave);
  wave.addEventListener("animationend", () => wave.remove(), { once: true });
});

function announce(text) {
  if (typeof document.ariaNotify === "function") {
    document.ariaNotify(text);
  } else {
    live.textContent = "";
    setTimeout(() => { live.textContent = text; }, 30);
  }
}

function toast(message, kind = "info") {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.id = `t-${Math.random().toString(36).slice(2)}`;
  el.setAttribute("popover", "manual");
  const row = document.createElement("div");
  row.className = "toast-row";
  const text = document.createElement("span");
  text.textContent = message;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "toast-close";
  close.setAttribute("popovertarget", el.id);
  close.setAttribute("popovertargetaction", "hide");
  close.setAttribute("aria-label", "关闭通知");
  close.textContent = "关闭";
  row.append(text, close);
  el.append(row);
  toastRegion.appendChild(el);

  const show = () => {
    if (typeof el.showPopover === "function") el.showPopover();
    else el.classList.add("toast-fallback");
  };
  show();
  announce(message);

  let timer = setTimeout(() => {
    if (el.matches(":focus-within")) { timer = setTimeout(dismiss, 1500); return; }
    dismiss();
  }, 3200);
  function dismiss() {
    clearTimeout(timer);
    if (typeof el.hidePopover === "function" && el.matches(":popover-open")) el.hidePopover();
    el.remove();
  }
  close.addEventListener("click", dismiss);
}

function setLocked(value) {
  locked = Boolean(value);
  if (editMode) { setStatus("preview", "编辑模式 · 不执行动作"); return; }
  // 预览是本机调试入口：即使系统锁定也允许点击，由服务端统一给出拦截结果。
  for (const el of grid.querySelectorAll("button.slot")) {
    el.disabled = locked && !preview;
    el.setAttribute("aria-disabled", locked && !preview ? "true" : "false");
  }
  if (locked && !preview) setStatus("locked", "系统已锁定，动作已暂停");
  else if (socket && socket.readyState === WebSocket.OPEN) {
    setStatus(preview ? "preview" : "online", preview ? "预览测试已连接" : "服务已连接");
  } else setStatus("offline", "连接已断开，正在重连");
}

function send(payload) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

function runAction(slot) {
  if (editMode) return;
  if (locked && !preview) { toast("系统已锁定", "error"); return; }
  const requestId = newRequestId();
  PENDING.set(requestId, slot.label);
  if (!send({ type: "action", slot_id: slot.id, request_id: requestId, confirmed: true })) {
    PENDING.delete(requestId);
    toast("未连接，动作未发送", "error");
  }
}

function selectSlot(id, notify = true) {
  selectedId = id;
  for (const el of grid.querySelectorAll("button.slot")) {
    el.classList.toggle("is-selected", el.dataset.id === id);
  }
  if (notify && parent !== window) {
    parent.postMessage({ type: "slot_select", id }, location.origin);
  }
}

function decorateEditSlots() {
  if (!editMode) return;
  for (const el of grid.querySelectorAll("button.slot")) {
    if (!el.querySelector(".slot-delete")) {
      const del = document.createElement("span");
      del.className = "slot-delete";
      del.textContent = "×";
      del.setAttribute("role", "button");
      del.setAttribute("aria-label", `删除 ${textOf(el, ".slot-label") || "槽位"}`);
      del.addEventListener("click", (event) => {
        event.stopPropagation();
        parent.postMessage({ type: "slot_delete", id: el.dataset.id }, location.origin);
      });
      el.appendChild(del);
    }
    for (const side of ["left", "right"]) {
      if (el.querySelector(`.slot-resize-${side}`)) continue;
      const handle = document.createElement("span");
      handle.className = `slot-resize slot-resize-${side}`;
      handle.dataset.side = side;
      handle.setAttribute("role", "separator");
      handle.setAttribute("aria-orientation", "vertical");
      handle.setAttribute("aria-label", `拖动调整${side === "left" ? "左" : "右"}侧宽度`);
      handle.addEventListener("click", (event) => event.stopPropagation());
      el.appendChild(handle);
    }
  }
  if (selectedId) {
    const el = grid.querySelector(`[data-id="${cssId(selectedId)}"]`);
    if (el) el.classList.add("is-selected");
  }
}

/**
 * 画布度量：行数取「能完整放下的行数」，且不少于内容实际占用行数。
 * 注意：只能用 padShell 的高度，不能用 scrollHeight / 100dvh —— 那会与视口高度形成回环。
 */
function canvasMetrics() {
  const cs = getComputedStyle(grid);
  const gap = parseFloat(cs.rowGap) || 8;
  const rowH = parseFloat(cs.gridAutoRows) || 104;
  const rect = grid.getBoundingClientRect();
  const step = rowH + gap;
  // 用布局数据算占用行，不用元素位置：拖动中的 transform 不会干扰测量。
  const usedRows = (currentSlots || []).reduce(
    (max, slot) => Math.max(max, (Number(slot.row) || 0) + 1), 0);
  const shellHeight = padShell ? padShell.getBoundingClientRect().height : rect.height;
  const fitsRows = Math.max(1, Math.floor((shellHeight + gap) / step));
  return {
    gap, rowH, usedRows,
    rows: Math.max(fitsRows, usedRows),
    cellW: Math.max(0, (rect.width - gap * (COLS - 1)) / COLS),
  };
}

/** 按度量重建底图；格数没变时不动 DOM，避免每帧 reflow。 */
function syncCanvas() {
  if (!preview || !canvasGrid) return;
  const { gap, rowH, rows, usedRows, cellW } = canvasMetrics();
  const total = rows * COLS;
  if (canvasGrid.childElementCount !== total) {
    const frag = document.createDocumentFragment();
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < COLS; c += 1) {
        const cell = document.createElement("span");
        cell.className = "canvas-cell";
        cell.dataset.row = String(r);
        cell.dataset.col = String(c);
        frag.appendChild(cell);
      }
    }
    canvasGrid.replaceChildren(frag);
  }
  const usedCells = currentSlots.reduce(
    (sum, slot) => sum + Math.max(1, Number(slot.col_span) || 1), 0);
  postMetrics({ cols: COLS, rows, usedRows, usedCells, cellW, cellH: rowH });
}

let lastMetricsKey = "";
function postMetrics(metrics) {
  if (parent === window) return;
  const payload = {
    type: "metrics",
    cols: metrics.cols,
    rows: metrics.rows,
    usedRows: metrics.usedRows,
    usedCells: metrics.usedCells,
    capacity: metrics.cols * metrics.rows,
    cellW: Math.round(metrics.cellW * 10) / 10,
    cellH: Math.round(metrics.cellH),
  };
  const key = JSON.stringify(payload);
  if (key === lastMetricsKey) return;
  lastMetricsKey = key;
  parent.postMessage(payload, location.origin);
}

let canvasFrame = 0;
function scheduleCanvasSync() {
  if (!preview || canvasFrame) return;
  canvasFrame = requestAnimationFrame(() => {
    canvasFrame = 0;
    syncCanvas();
  });
}

/**
 * 让 1×1 是正方形：单列宽由容器宽度决定，行高跟着列宽走，量出列宽写进 --row-h。
 * 列宽只依赖容器宽度（不依赖行高），所以不会与测量形成回环。
 */
let lastGridWidth = -1;
function syncCellSize() {
  if (!padShell) return;
  const width = grid.getBoundingClientRect().width;
  if (!(width > 40)) return;
  if (Math.abs(width - lastGridWidth) < 0.5) return;
  lastGridWidth = width;
  const gap = parseFloat(getComputedStyle(grid).columnGap) || 8;
  const cell = (width - gap * (COLS - 1)) / COLS;
  if (!(cell > 12)) return;
  padShell.style.setProperty("--row-h", `${cell.toFixed(2)}px`);
  // 方格太小（手机竖屏 8 列约 39px）时切换紧凑排版，避免文字被裁。
  document.body.classList.toggle("slot-compact", cell < 58);
  scheduleCanvasSync();
}

/** 左右拖动槽位边缘：只改变当前槽位与相邻槽位宽度，其余槽位保持原位。 */
function columnStep() {
  const width = grid.getBoundingClientRect().width;
  const gap = parseFloat(getComputedStyle(grid).columnGap) || 8;
  return Math.max(1, (width + gap) / COLS);
}

function adjacentSlot(slot, side) {
  const rect = slotRect(slot);
  return currentSlots.find((candidate) => {
    if (candidate.id === slot.id) return false;
    const other = slotRect(candidate);
    if (other.row !== rect.row) return false;
    return side === "right"
      ? other.col === rect.col + rect.span
      : other.col + other.span === rect.col;
  }) || null;
}

/** 没有紧邻槽位时，能向该方向扩展的空闲列数（遇到其他槽位就停）。 */
function freeGrow(slot, side) {
  const rect = slotRect(slot);
  if (side === "right") {
    let limit = COLS;
    for (const other of currentSlots) {
      const o = slotRect(other);
      if (other.id === slot.id || o.row !== rect.row) continue;
      if (o.col >= rect.col + rect.span) limit = Math.min(limit, o.col);
    }
    return Math.max(0, limit - (rect.col + rect.span));
  }
  let limit = 0;
  for (const other of currentSlots) {
    const o = slotRect(other);
    if (other.id === slot.id || o.row !== rect.row) continue;
    if (o.col + o.span <= rect.col) limit = Math.max(limit, o.col + o.span);
  }
  return Math.max(0, rect.col - limit);
}

function applyResizeSpan(span) {
  const r = resizing;
  const grow = span - r.startSpan;
  r.slot.col_span = span;
  r.slot.col = r.side === "left" ? r.startCol - grow : r.startCol;
  r.el.style.gridColumn = `${r.slot.col + 1} / span ${span}`;
  if (r.neighbor) {
    r.neighbor.col_span = r.neighborSpan - grow;
    if (r.side === "right") r.neighbor.col = r.neighborCol + grow;
    if (r.neighborEl) {
      r.neighborEl.style.gridColumn = `${r.neighbor.col + 1} / span ${r.neighbor.col_span}`;
    }
  }
}

function onResizeMove(event) {
  if (!resizing) return;
  const raw = Math.round((event.clientX - resizing.startX) / columnStep());
  // 左边缘向左拖是变宽；右边缘向右拖才是变宽。
  const delta = resizing.side === "left" ? -raw : raw;
  const maxSpan = resizing.startSpan + resizing.maxGrow;
  applyResizeSpan(Math.max(1, Math.min(maxSpan, resizing.startSpan + delta)));
}

function endResize() {
  document.removeEventListener("pointermove", onResizeMove);
  document.removeEventListener("pointerup", endResize);
  document.removeEventListener("pointercancel", endResize);
  if (!resizing) return;
  const r = resizing;
  try { r.el.releasePointerCapture(r.pointerId); } catch (err) { /* 已释放 */ }
  r.el.classList.remove("is-resizing");
  parent.postMessage({
    type: "slot_resize",
    id: r.slot.id,
    col: r.slot.col,
    col_span: r.slot.col_span,
    neighbor: r.neighbor ? {
      id: r.neighbor.id,
      col: r.neighbor.col,
      col_span: r.neighbor.col_span,
    } : null,
  }, location.origin);
  scheduleCanvasSync();
  resizing = null;
}

grid.addEventListener("pointerdown", (event) => {
  const handle = closestOf(event.target, ".slot-resize");
  if (!editMode || !handle || resizing) return;
  const el = handle.closest(".slot");
  const slot = currentSlots.find((item) => item.id === (el ? el.dataset.id : null));
  if (!el || !slot) return;
  event.preventDefault();
  event.stopPropagation();
  const side = handle.dataset.side;
  const neighbor = adjacentSlot(slot, side);
  const startSpan = Math.max(1, Number(slot.col_span) || 1);
  const startCol = Number(slot.col) || 0;
  const maxGrow = neighbor
    ? Math.max(0, (Number(neighbor.col_span) || 1) - 1)
    : freeGrow(slot, side);
  resizing = {
    el, handle, slot, side, neighbor,
    neighborEl: neighbor ? grid.querySelector(`[data-id="${cssId(neighbor.id)}"]`) : null,
    startX: event.clientX, pointerId: event.pointerId,
    startSpan, startCol, maxGrow,
    neighborSpan: neighbor ? Math.max(1, Number(neighbor.col_span) || 1) : 0,
    neighborCol: neighbor ? Number(neighbor.col) || 0 : 0,
  };
  handle.classList.add("is-resizing");
  try { handle.setPointerCapture(event.pointerId); } catch (err) { /* 不支持捕获 */ }
  document.addEventListener("pointermove", onResizeMove);
  document.addEventListener("pointerup", endResize);
  document.addEventListener("pointercancel", endResize);
});

/* ---------- 自由摆放：槽位可以拖到任意空格子，其他槽位保持原位 ---------- */
let drag = null;
let lastDragEnd = 0;
const DRAG_THRESHOLD = 4;

/** 单格步长：列宽来自实际布局，行高即正方形边长。 */
function gridStep() {
  const cs = getComputedStyle(grid);
  const gap = parseFloat(cs.columnGap) || 8;
  const rowH = parseFloat(cs.gridAutoRows) || 104;
  const rect = grid.getBoundingClientRect();
  const cellW = (rect.width - gap * (COLS - 1)) / COLS;
  return { rect, stepX: cellW + gap, stepY: rowH + gap };
}

function ensureDropGhost() {
  let ghost = grid.querySelector(".drop-ghost");
  if (!ghost) {
    ghost = document.createElement("div");
    ghost.className = "drop-ghost";
    ghost.setAttribute("aria-hidden", "true");
    grid.appendChild(ghost);
  }
  return ghost;
}

/** 指针位置 → 对齐到最近的格子；拖动时保持抓取点在槽位内的相对位置。 */
function dragTarget(event) {
  const { rect, stepX, stepY } = gridStep();
  const span = slotRect(drag.slot).span;
  const col = Math.round((event.clientX - rect.left - drag.grabX) / stepX);
  const row = Math.round((event.clientY - rect.top - drag.grabY) / stepY);
  const safeCol = Math.max(0, Math.min(COLS - span, col));
  const safeRow = Math.max(0, row);
  return {
    row: safeRow, col: safeCol, span,
    free: isAreaFree(currentSlots, safeRow, safeCol, span, drag.slot.id),
  };
}

function onDragMove(event) {
  if (!drag) return;
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  if (!drag.moved) {
    if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    drag.el.classList.add("is-dragging");
  }
  event.preventDefault();
  drag.el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
  const target = dragTarget(event);
  drag.target = target;
  const ghost = ensureDropGhost();
  ghost.style.gridColumn = `${target.col + 1} / span ${target.span}`;
  ghost.style.gridRow = `${target.row + 1} / span 1`;
  ghost.classList.toggle("is-blocked", !target.free);
}

function onDragEnd() {
  document.removeEventListener("pointermove", onDragMove);
  document.removeEventListener("pointerup", onDragEnd);
  document.removeEventListener("pointercancel", onDragEnd);
  const d = drag;
  drag = null;
  if (!d) return;
  d.el.classList.remove("is-dragging");
  d.el.style.transform = "";
  const ghost = grid.querySelector(".drop-ghost");
  if (ghost) ghost.remove();
  if (!d.moved) return;
  lastDragEnd = performance.now();
  const from = slotRect(d.slot);
  const target = d.target;
  if (!target || !target.free) {
    if (target) announce("这个位置放不下，已回到原位");
    return;
  }
  if (target.row === from.row && target.col === from.col) return;
  d.slot.row = target.row;
  d.slot.col = target.col;
  d.el.style.gridColumn = `${target.col + 1} / span ${from.span}`;
  d.el.style.gridRow = `${target.row + 1} / span 1`;
  selectSlot(d.slot.id);
  parent.postMessage(
    { type: "slot_move", id: d.slot.id, row: target.row, col: target.col },
    location.origin,
  );
  scheduleCanvasSync();
}

grid.addEventListener("pointerdown", (event) => {
  if (!editMode || drag || resizing) return;
  if (event.pointerType === "mouse" && event.button !== 0) return;
  const el = closestOf(event.target, ".slot");
  if (!el || event.target.closest(".slot-resize, .slot-delete")) return;
  const slot = currentSlots.find((item) => item.id === el.dataset.id);
  if (!slot) return;
  const rect = el.getBoundingClientRect();
  drag = {
    el, slot, pointerId: event.pointerId,
    startX: event.clientX, startY: event.clientY,
    grabX: event.clientX - rect.left,
    grabY: event.clientY - rect.top,
    moved: false, target: null,
  };
  document.addEventListener("pointermove", onDragMove);
  document.addEventListener("pointerup", onDragEnd);
  document.addEventListener("pointercancel", onDragEnd);
});

/** 编辑模式下点空白格：直接在该格新建槽位。 */
if (canvasGrid) canvasGrid.addEventListener("click", (event) => {
  if (!editMode) return;
  const cell = closestOf(event.target, ".canvas-cell");
  if (!cell) return;
  const row = Number(cell.dataset.row) || 0;
  const col = Number(cell.dataset.col) || 0;
  if (!isAreaFree(currentSlots, row, col, 1)) { announce("这个格子已被占用"); return; }
  parent.postMessage({ type: "cell_add", row, col }, location.origin);
});

function handleSlot(slot) {
  if (editMode) {
    // 刚刚拖动过，不把 pointerup 后的 click 当成选中。
    if (performance.now() - lastDragEnd < 300) return;
    selectSlot(slot.id);
    return;
  }
  const now = Date.now();
  if (now - (LAST_TAP.get(slot.id) || 0) < 350) return;
  LAST_TAP.set(slot.id, now);
  if (!slot.confirm) { runAction(slot); return; }
  confirmSlot = slot;
  confirmTitle.textContent = `确认执行「${slot.label}」？`;
  confirmBody.textContent = "这个动作会立即在本机执行。";
  confirmDialog.returnValue = "";
  confirmDialog.showModal();
}

confirmDialog.addEventListener("close", () => {
  const value = confirmDialog.returnValue;
  confirmDialog.returnValue = "";
  const slot = confirmSlot;
  confirmSlot = null;
  if (value === "confirm" && slot) runAction(slot);
});

function handleMessage(message) {
  switch (message.type) {
    case "hello_ack":
    case "layout": {
      const next = Number(message.revision);
      // force：配置页本地改动后立刻同步，不等 revision 变化。
      if (message.force || next !== revision || !grid.children.length) {
        revision = next;
        currentSlots = message.slots || [];
        renderSlots(grid, currentSlots, { onSlot: handleSlot });
        scheduleCanvasSync();
        decorateEditSlots();
        updateStats(grid, message.stats || stats);
      }
      if (typeof message.locked === "boolean") setLocked(message.locked);
      break;
    }
    case "stats":
      stats = message.stats;
      updateStats(grid, stats);
      break;
    case "lock":
      setLocked(message.locked);
      break;
    case "action_result": {
      PENDING.delete(message.request_id);
      // 成功不再弹提示，避免遮挡槽位；失败仍需让用户看到原因。
      if (!message.ok) toast(message.message || "执行失败", "error");
      break;
    }
    case "reauth":
      toast(message.reason === "kicked" ? "配对已被电脑端剔除" : "配对码已修改，请重新配对", "error");
      setTimeout(() => {
        location.href = message.reason === "kicked" ? "/login?reason=kicked" : "/login?reason=reauth";
      }, 900);
      break;
    case "lang":
      // 语言由配置页决定，这里只跟随，不提供切换入口。
      if (window.LampI18n && window.LampI18n.setLang) window.LampI18n.setLang(message.lang);
      break;
    case "pong":
      break;
    case "error":
      toast(message.message || "服务端错误", "error");
      break;
    default:
      break;
  }
}

function connect() {
  clearTimeout(retryTimer);
  clearInterval(pingTimer);
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const clientType = preview ? "preview" : "phone";
  socket = new WebSocket(`${scheme}://${location.host}/ws?client=${clientType}`);
  setStatus(preview ? "preview" : "connecting",
    preview ? "预览测试连接中…" : (retryIndex ? "正在重连…" : "连接中…"));

  socket.addEventListener("open", () => {
    retryIndex = 0;
    setStatus(preview ? "preview" : (locked ? "locked" : "online"),
      preview ? "预览测试已连接" : (locked ? "系统已锁定" : "服务已连接"));
    send({ type: "hello", client: clientType });
    pingTimer = setInterval(() => send({ type: "ping", ts: Math.floor(Date.now() / 1000) }), 5000);
  });

  socket.addEventListener("message", (event) => {
    try { handleMessage(JSON.parse(event.data)); }
    catch (err) { console.warn("bad ws message", err); }
  });

  socket.addEventListener("close", () => {
    clearInterval(pingTimer);
    setStatus("offline", "连接已断开，正在重连");
    const delay = BACKOFF[Math.min(retryIndex, BACKOFF.length - 1)];
    retryIndex += 1;
    retryTimer = setTimeout(connect, delay * 1000);
  });

  socket.addEventListener("error", () => socket.close());
}

async function init() {
  try {
    if (typeof renderSlots !== "function") {
      throw new Error("公共脚本 shared.js 未加载，请刷新页面");
    }
    const response = await fetch("/api/state", { credentials: "same-origin" });
    if (response.status === 401) { location.href = "/login"; return; }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const state = await response.json();
    revision = state.revision;
    locked = Boolean(state.locked);
    stats = state.stats;
    currentSlots = state.slots || [];
    renderSlots(grid, currentSlots, { onSlot: handleSlot });
    scheduleCanvasSync();
    decorateEditSlots();
    updateStats(grid, stats);
    setLocked(locked);
    if (preview) {
      window.addEventListener("message", (event) => {
        if (event.origin !== location.origin) return;
        const data = event.data;
        if (data && data.type === "layout") {
          revision = typeof data.revision === "number" ? data.revision : revision;
          currentSlots = data.slots || [];
          renderSlots(grid, currentSlots, { onSlot: handleSlot });
          scheduleCanvasSync();
          decorateEditSlots();
          setLocked(false);
        } else if (editMode && data && data.type === "select") {
          selectSlot(data.id, false);
        }
      });
    }
    if (editMode) setStatus("preview", "编辑模式 · 不执行动作");
    else connect(); // 测试预览与手机端连 WebSocket，点击槽位会真正执行
    // 列数与行高都挂在 .pad-shell 上，底图与槽位两个网格读到同一份。
    if (padShell) padShell.style.setProperty("--grid-cols", String(COLS));
    syncCellSize();
    // 只观察槽位网格：观察 .pad-shell 会因为底图变高而反过来触发自己。
    if (typeof ResizeObserver === "function") {
      new ResizeObserver((entries) => {
        // 宽度变化（窗口缩放 / iframe 尺寸变化）要重算行高，保持正方形。
        const w = entries[0].contentRect.width;
        if (Math.abs(w - lastGridWidth) > 0.5) syncCellSize();
        scheduleCanvasSync();
      }).observe(grid);
    }
    window.addEventListener("resize", () => {
      syncCellSize();
      scheduleCanvasSync();
    }, { passive: true });
    if (preview && parent !== window) {
      parent.postMessage({ type: "preview_ready", editMode }, location.origin);
    }
    setInterval(() => updateClock(grid), 1000);
  } catch (err) {
    setStatus("offline", "服务连接失败");
    const text = `初始化失败：${err && err.message ? err.message : err}`;
    reportClientError(text);
    toast(text, "error");
  }
}

init();
