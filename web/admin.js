/* 经典脚本写法：配置页也可能在手机浏览器里打开。 */
var LampShared = window.LampShared || {};
var COLS = LampShared.COLS || 8;
var newRequestId = LampShared.newRequestId;
var isAreaFree = LampShared.isAreaFree;

const $ = (id) => document.getElementById(id);

function reportClientError(message) {
  try {
    fetch("/api/log/client", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      keepalive: true,
      body: JSON.stringify({
        message: String(message || "未知错误").slice(0, 500),
        source: "配置页",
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

const form = $("slot-form");
const preview = $("preview");
const live = $("live");
const activityList = $("activity-list");
const logDialog = $("log-dialog");
const adminStatusText = $("admin-status").querySelector("span:last-child");

const ACTION_TYPES = {
  volume_step: {
    number: true, min: -100, max: 100, numberLabel: "音量变化量（-100 ~ 100）",
    hint: "正数增大音量，负数减小音量。",
  },
  brightness_step: {
    number: true, min: -100, max: 100, numberLabel: "亮度变化量（-100 ~ 100）",
    hint: "正数提高亮度，负数降低亮度；需要显示器支持 DDC/CI，或笔记本支持 WMI 亮度调节。",
  },
  volume_set: {
    number: true, min: 0, max: 100, numberLabel: "目标音量（0 ~ 100）",
    hint: "直接把系统音量设为指定百分比。",
  },
  volume_mute: { hint: "切换系统静音状态，无需附加参数。" },
  lock_screen: { hint: "立即锁定 Windows 会话，无需附加参数。" },
  close_window: { title: true, hint: "向标题包含关键字的窗口发送关闭请求。" },
  hotkey: { hotkey: true, hint: "模拟发送一次系统级按键：普通组合键交给当前前台窗口，Win 类热键交给 Windows 外壳处理。" },
  launch_exe: { path: true, args: true, hint: "运行本机已存在的程序，标题和图标会从程序带入。" },
  run_script: { path: true, args: true, interpreter: true, hint: "运行本机已存在的脚本，可指定解释器。" },
};

let layout = { revision: 0, slots: [] };
let config = { pair_code: "", allowed_paths: [] };
let currentId = null;
let portrait = false;
let editMode = true;
let hotkeyValue = "";
let hotkeyPrefix = [];      // 点「Win + …」后待补主键的前缀，如 ["Win"]
let activities = [];
let logEvents = [];
let session = { paired: false, client: "", at: "", phone_online: false };
let adminSocket = null;
let adminPing = null;
let logTimer = null;
let saveTimer = null;
let saving = false;
let saveFailed = false;
let pendingSave = false;
let saveMessage = "";

/** 键盘快捷键：把 KeyboardEvent 换算成后端认识的 "Ctrl + F" 形式。 */
const MODIFIER_EVENT_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph"]);
const CODE_KEY_NAMES = {
  Space: "Space", Escape: "Esc", Enter: "Enter", Tab: "Tab", Backspace: "Backspace",
  Delete: "Delete", Insert: "Insert", Home: "Home", End: "End",
  PageUp: "PageUp", PageDown: "PageDown",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  PrintScreen: "PrintScreen", CapsLock: "CapsLock", NumLock: "NumLock",
  ScrollLock: "ScrollLock", ContextMenu: "Apps", Pause: "Pause",
  Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]",
  Backslash: "\\", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/",
};

function keyFromEvent(event) {
  const code = event.code || "";
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit(\d)$/.exec(code);
  if (digit) return digit[1];
  const fn = /^F(\d{1,2})$/.exec(code);
  if (fn) return `F${fn[1]}`;
  if (CODE_KEY_NAMES[code]) return CODE_KEY_NAMES[code];
  if (event.key && event.key.length === 1) return event.key.toUpperCase();
  return "";
}

function pressedModifiers(event) {
  const mods = [];
  if (event.ctrlKey) mods.push("Ctrl");
  if (event.shiftKey) mods.push("Shift");
  if (event.altKey) mods.push("Alt");
  if (event.metaKey) mods.push("Win");
  return mods;
}

function renderHotkey() {
  const input = $("action-hotkey");
  hotkeyPrefix = [];
  input.value = hotkeyValue;
  delete input.dataset.pending;
}

function setHotkeyValue(value) {
  hotkeyPrefix = [];
  hotkeyValue = value;
  renderHotkey();
}

/** 点「Win + …」后进入前缀模式：输入框先显示 "Win + "，等用户按下一个键再定稿。
 *  浏览器永远收不到 Win 组合的完整按键（会被系统外壳抢走），只能这样配。 */
function startHotkeyPrefix(mods) {
  hotkeyPrefix = mods.filter(Boolean);
  if (!hotkeyPrefix.length) return;
  hotkeyValue = "";
  const input = $("action-hotkey");
  input.value = `${hotkeyPrefix.join(" + ")} + `;
  input.dataset.pending = "1";
  input.focus();
}

function endHotkeyPrefix() {
  hotkeyPrefix = [];
  const input = $("action-hotkey");
  delete input.dataset.pending;
}

function onHotkeyKeydown(event) {
  // 不拦截普通 Tab，保留键盘切换焦点的能力（前缀模式下 Tab 也照常放行）
  const plainTab = event.key === "Tab"
    && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey;
  if (plainTab) return;

  const mods = pressedModifiers(event);
  const isModifier = MODIFIER_EVENT_KEYS.has(event.key);
  const prefix = [...hotkeyPrefix];

  // 既没按修饰键、也没点过 Win + …：普通字符交给浏览器输入，由 input 事件同步
  if (!isModifier && mods.length === 0 && prefix.length === 0) return;

  event.preventDefault();
  const input = event.currentTarget;

  if (isModifier) {
    const merged = [...new Set([...prefix, ...mods])];
    input.value = merged.length ? `${merged.join(" + ")} + …` : "";
    input.dataset.pending = "1";
    return;
  }

  const key = keyFromEvent(event);
  if (!key) return;

  // 前缀模式下按 Backspace/Delete/Esc 视为放弃，而不是配成 Win + Backspace
  if (prefix.length && ["Backspace", "Delete", "Esc", "Escape"].includes(key)) {
    endHotkeyPrefix();
    hotkeyValue = "";
    input.value = "";
    return;
  }

  const merged = [...new Set([...prefix, ...mods])];
  setHotkeyValue([...merged, key].join(" + "));
}

function onHotkeyInput(event) {
  // 手输只单向同步，绝不回写 input.value，否则光标每输一个字就跳到末尾
  hotkeyPrefix = [];
  hotkeyValue = event.currentTarget.value;
  delete event.currentTarget.dataset.pending;
}

function onHotkeyKeyup(event) {
  const input = $("action-hotkey");
  if (input.dataset.pending !== "1") return;
  if (MODIFIER_EVENT_KEYS.has(event.key)) return;  // 等所有修饰键松开再收尾
  const mods = pressedModifiers(event);
  if (hotkeyPrefix.length) {
    // 前缀模式下松手：保留 "Win + …"，等用户接着按主键
    const merged = [...new Set([...hotkeyPrefix, ...mods])];
    input.value = `${merged.join(" + ")} + …`;
    input.dataset.pending = "1";
    return;
  }
  if (mods.length) input.value = `${mods.join(" + ")} + …`;
  else { input.value = hotkeyValue; delete input.dataset.pending; }
}

async function onHotkeyBlur(event) {
  const input = event.currentTarget;
  if (hotkeyPrefix.length) {
    // 只点了「Win + …」却没按后续键：直接丢弃，不留半截值
    endHotkeyPrefix();
    hotkeyValue = "";
    input.value = "";
    return;
  }
  if (input.dataset.pending === "1") {
    // 焦点跑掉时丢弃半截状态
    delete input.dataset.pending;
    input.value = hotkeyValue;
  }
  const raw = input.value.trim();
  if (!raw) return;
  const check = await verifyHotkey(raw);
  // await 期间可能已进入前缀模式（点了「Win + …」），此时不要覆盖输入框
  if (hotkeyPrefix.length) return;
  if (input.value.trim() !== raw) return;
  if (check.ok) setHotkeyValue(check.combo);
}

async function verifyHotkey(combo) {
  try {
    const response = await fetch(`/api/hotkey/check?combo=${encodeURIComponent(combo.trim())}`);
    if (!response.ok) return { ok: false, message: `校验接口不可用（HTTP ${response.status}）` };
    return await response.json();
  } catch (err) {
    return { ok: false, message: err.message || "校验失败" };
  }
}

function renderMeta() {
  const state = saveFailed ? "自动保存失败" : saving ? "保存中…" : "自动保存";
  $("revision").textContent = `revision ${layout.revision} · ${layout.slots.length} 个槽位 · ${state}`;
}

function applyPreviewSrc() {
  const params = new URLSearchParams({
    preview: "1",
    orientation: portrait ? "portrait" : "landscape",
  });
  if (editMode) params.set("mode", "edit");
  preview.src = `/?${params.toString()}`;
  preview.classList.toggle("portrait", portrait);
  preview.classList.toggle("landscape", !portrait);
  $("preview-title-text").textContent = `手机端预览（${portrait ? "竖屏" : "横屏"}）`;
  $("orientation-toggle").textContent = portrait ? "切换横屏" : "切换竖屏";
  $("mode-test").classList.toggle("is-active", !editMode);
  $("mode-edit").classList.toggle("is-active", editMode);
  $("mode-test").setAttribute("aria-pressed", String(!editMode));
  $("mode-edit").setAttribute("aria-pressed", String(editMode));
  $("preview-help-tip").textContent = editMode
    ? "编辑模式：拖动槽位可放到任意空格子（其他槽位不动、空位不补位）；点空白格直接新建；左右边缘拖动改宽度（相邻最少 1 列）；点槽位配置，× 删除。一格 = 1×1。"
    : "测试模式：点击槽位会直接在本机执行动作，实时消息会标注来源。虚线格是画布底图，一格 = 1×1。";
  $("preview-metrics").textContent = "画布度量读取中…";
}

function announce(text) {
  if (typeof document.ariaNotify === "function") document.ariaNotify(text);
  else { live.textContent = ""; setTimeout(() => { live.textContent = text; }, 30); }
}

/** 页内提示（不使用浮层 toast）：显示在配置列底部，4 秒后自动收起。 */
let noteTimer = null;
function note(message, kind = "info") {
  const el = $("inline-note");
  if (!el) return;
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = false;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { el.hidden = true; el.textContent = ""; }, 4000);
  announce(message);
}

function setAdminStatus(kind, text) {
  $("admin-status").className = `status ${kind}`;
  adminStatusText.textContent = text;
}

function renderActivities() {
  activityList.replaceChildren();
  if (!activities.length) {
    const empty = document.createElement("li");
    empty.className = "activity-empty";
    empty.textContent = "暂无消息";
    activityList.appendChild(empty);
    return;
  }
  for (const event of activities) {
    const li = document.createElement("li");
    li.className = `activity-item ${event.ok === true ? "ok" : event.ok === false ? "fail" : "pending"}`;
    const time = document.createElement("time");
    time.textContent = event.at || "";
    const source = document.createElement("span");
    source.className = "activity-source";
    source.dataset.source = event.source || "unknown";
    source.textContent = event.sourceLabel || "未知设备";
    const body = document.createElement("span");
    body.className = "activity-body";
    body.textContent = `${event.phase === "tap" ? "点击" : "结果"} · ${event.label} · ${event.message}`;
    li.append(time, source, body);
    activityList.appendChild(li);
  }
  activityList.scrollTop = activityList.scrollHeight;
}

function pushActivity(event) {
  activities.push(event);
  if (activities.length > 100) activities = activities.slice(-100);
  renderActivities();
  // 实时消息已经落在右侧列表里，不再额外弹提示。
  const source = event.sourceLabel || "未知设备";
  const prefix = event.phase === "tap" ? "点击" : "执行结果";
  announce(`${source} · ${prefix}：${event.label} ${event.message}`);
}

function connectAdminSocket() {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  adminSocket = new WebSocket(`${scheme}://${location.host}/ws?client=admin`);
  setAdminStatus("", "消息连接中…");
  adminSocket.addEventListener("open", () => {
    setAdminStatus("online", "实时消息已连接");
    adminSocket.send(JSON.stringify({ type: "hello", client: "admin" }));
    clearInterval(adminPing);
    adminPing = setInterval(() => {
      if (adminSocket && adminSocket.readyState === WebSocket.OPEN) {
        adminSocket.send(JSON.stringify({ type: "ping", ts: Date.now() }));
      }
    }, 5000);
  });
  adminSocket.addEventListener("message", (event) => {
    try {
      const message = JSON.parse(event.data);
      if (message.type === "activity") pushActivity(message);
      else if (message.type === "event") pushLogEvent(message.event);
      else if (message.type === "session") { session = message.session; renderSession(); }
      else if (message.type === "reauth") {
        note(message.reason === "kicked" ? "该设备已被剔除" : "配对码已修改，请重新配对", "error");
      }
    } catch (err) {
      console.warn("bad ws message", err);
    }
  });
  adminSocket.addEventListener("close", () => {
    clearInterval(adminPing);
    setAdminStatus("", "消息连接断开，正在重连");
    setTimeout(connectAdminSocket, 3000);
  });
  adminSocket.addEventListener("error", () => adminSocket.close());
}

function renderLog() {
  if (!logEvents.length) {
    $("log-output").textContent = "（暂无日志）";
    $("log-meta").textContent = "";
    return;
  }
  $("log-output").textContent = logEvents
    .map((event) => `${event.at}  [${event.kind}]  ${event.text}`)
    .join("\n");
  $("log-meta").textContent = `${logEvents.length} 条事件`;
}

function pushLogEvent(event) {
  if (!event) return;
  logEvents.push(event);
  if (logEvents.length > 300) logEvents = logEvents.slice(-300);
  renderLog();
}

async function refreshLogs() {
  try {
    const response = await fetch("/api/logs?limit=300");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    logEvents = data.events || [];
    renderLog();
  } catch (err) {
    $("log-output").textContent = `读取失败：${err.message}`;
    $("log-meta").textContent = "";
  }
}

function renderSession() {
  const online = session.phone_online ? "在线" : "离线";
  $("session-info").textContent = session.paired
    ? `当前配对：1 台 · ${online} · ${session.client} · ${session.at}`
    : "当前配对：0 台 · 在线：0 台（等待手机扫码配对）";
}

async function refreshSession() {
  try {
    const response = await fetch("/api/auth/session");
    if (response.ok) {
      session = await response.json();
      renderSession();
    }
  } catch (err) {
    console.warn("session refresh failed", err);
  }
}

function syncPreview() {
  if (!preview.contentWindow) return;
  preview.contentWindow.postMessage(
    { type: "layout", revision: layout.revision, slots: layout.slots },
    location.origin,
  );
  if (currentId) preview.contentWindow.postMessage({ type: "select", id: currentId }, location.origin);
}

function applyMetrics(data) {
  const el = $("preview-metrics");
  if (!el) return;
  const cols = Number(data.cols) || COLS;
  const rows = Number(data.rows) || 0;
  const capacity = Number(data.capacity) || cols * rows;
  const used = Number(data.usedCells) || 0;
  const cellW = Math.round(Number(data.cellW) || 0);
  const cellH = Math.round(Number(data.cellH) || 0);
  const text = `${cols} 列 × ${rows} 行 · 容量 ${capacity} 格 · 已用 ${used} 格 · 单格 ${cellW} × ${cellH} px`;
  if (el.textContent !== text) el.textContent = text;
}

function toggle(id, visible) { $(id).hidden = !visible; }

function appName(path) {
  return String(path || "").split(/[\\/]/).pop().replace(/\.[^.]+$/, "").trim();
}

function syncIconPreview() {
  const img = $("action-icon-preview");
  const path = $("action-path").value.trim();
  if (img.dataset.path === path) return;
  img.dataset.path = path;
  if (!path) { img.hidden = true; img.removeAttribute("src"); return; }
  img.hidden = false;
  img.src = `/api/icon?path=${encodeURIComponent(path)}`;
}

function syncDialogFields() {
  const kind = $("slot-kind").value;
  const type = $("action-type").value;
  const meta = ACTION_TYPES[type] || {};

  toggle("slot-metric-wrap", kind === "monitor");
  toggle("slot-action-wrap", kind === "action");
  toggle("slot-confirm-wrap", kind === "action");
  toggle("kind-hint", kind !== "action");
  if (kind === "monitor") $("kind-hint").textContent = "监控槽位显示采样值，无需执行前确认。";
  if (kind === "clock") $("kind-hint").textContent = "时钟槽位直接显示本机时间，无需附加属性。";

  toggle("action-hint", kind === "action");
  $("action-hint").textContent = meta.hint || "";
  toggle("action-path-wrap", kind === "action" && Boolean(meta.path));
  toggle("action-interpreter-wrap", kind === "action" && Boolean(meta.interpreter));
  toggle("action-args-wrap", kind === "action" && Boolean(meta.args));
  toggle("action-number-wrap", kind === "action" && Boolean(meta.number));
  toggle("action-title-wrap", kind === "action" && Boolean(meta.title));
  toggle("action-hotkey-wrap", kind === "action" && Boolean(meta.hotkey));

  if (meta.number) {
    const number = $("action-number");
    number.min = String(meta.min);
    number.max = String(meta.max);
    number.placeholder = meta.min < 0 ? "例如 -5 或 5" : "0-100";
    $("action-number-label").textContent = meta.numberLabel;
  }
  if (kind === "action" && type === "launch_exe") syncIconPreview();
  else { $("action-icon-preview").hidden = true; }
}

/** 顶部「更新 / 删除」只在选中槽位时可用。 */
function setSlotActions(enabled) {
  $("save-slot").disabled = !enabled;
  $("delete-slot").disabled = !enabled;
}

function fillForm(slot) {
  currentId = slot.id;
  form.hidden = false;
  setSlotActions(true);
  $("empty-config").hidden = true;
  $("slot-label").value = slot.label || "";
  $("slot-icon").value = slot.icon || "";
  $("slot-kind").value = slot.kind || "action";
  $("slot-metric").value = slot.metric || "cpu";
  $("slot-cols").value = slot.col_span || 1;
  $("slot-confirm").checked = Boolean(slot.confirm);

  const action = slot.action || { type: "volume_step", delta: 5 };
  $("action-type").value = ACTION_TYPES[action.type] ? action.type : "volume_step";
  $("action-path").value = action.path || "";
  $("action-args").value = (action.args || []).join(",");
  $("action-interpreter").value = action.interpreter || "pythonw";
  $("action-number").value = (action.level !== undefined ? action.level
    : (action.delta !== undefined ? action.delta : ""));
  $("action-title").value = action.title_contains || "";
  hotkeyValue = action.type === "hotkey" ? (action.combo || "") : "";
  renderHotkey();
  $("action-icon-preview").dataset.path = "";
  syncDialogFields();
}

function clearSelection() {
  currentId = null;
  form.hidden = true;
  setSlotActions(false);
  $("empty-config").hidden = false;
}

function selectSlot(id, fromPreview = true) {
  const slot = layout.slots.find((item) => item.id === id);
  if (!slot) return;
  fillForm(slot);
  if (!fromPreview && preview.contentWindow) {
    preview.contentWindow.postMessage({ type: "select", id }, location.origin);
  }
}

function collectSlot(existing = null) {
  const kind = $("slot-kind").value;
  const colSpan = Math.max(1, Math.min(COLS, Number($("slot-cols").value) || 1));
  let label = $("slot-label").value.trim();
  let icon = $("slot-icon").value.trim().toUpperCase();

  if (kind === "action") {
    const meta = ACTION_TYPES[$("action-type").value] || {};
    if (meta.path) {
      const path = $("action-path").value.trim();
      if (!path) throw new Error("请填写程序或脚本的完整路径");
      const name = appName(path);
      if (!label || ["新动作", "APP"].includes(label)) label = name;
      if (!icon || icon === "NEW") icon = name.slice(0, 8).toUpperCase();
    }
    if (meta.hotkey) {
      const combo = $("action-hotkey").value.trim();
      if (!combo) throw new Error("请填写或录制一个快捷键，例如 Win + R");
      // 名称留空时直接用组合键当标题，落在手机端也一眼看得懂
      if (!label || ["新动作", "快捷键"].includes(label)) label = combo;
      if (!icon || icon === "NEW") icon = "KEY";
    }
  }

  const slot = {
    id: currentId,
    kind,
    row: existing ? existing.row : 0,
    col: existing ? existing.col : 0,
    row_span: 1,
    col_span: colSpan,
    label: label || currentId,
    icon: icon || kind.slice(0, 4).toUpperCase(),
    confirm: kind === "action" && $("slot-confirm").checked,
  };

  if (kind === "monitor") {
    slot.metric = $("slot-metric").value;
  } else if (kind === "action") {
    const type = $("action-type").value;
    const meta = ACTION_TYPES[type] || {};
    const action = { type };
    if (meta.path) {
      const path = $("action-path").value.trim();
      if (!path) throw new Error("请填写程序或脚本的完整路径");
      action.path = path;
      const args = $("action-args").value.split(",").map((a) => a.trim()).filter(Boolean);
      if (args.length) action.args = args;
      if (meta.interpreter) action.interpreter = $("action-interpreter").value;
    }
    if (meta.number) {
      const value = Number($("action-number").value);
      if (!Number.isFinite(value) || value < meta.min || value > meta.max) {
        throw new Error(`${meta.numberLabel}超出范围`);
      }
      if (type === "volume_set") action.level = value;
      else action.delta = value;
    }
    if (meta.title) {
      const title = $("action-title").value.trim();
      if (!title) throw new Error("请填写窗口标题关键字");
      action.title_contains = title;
    }
    if (meta.hotkey) {
      if ($("action-hotkey").dataset.pending === "1") throw new Error("请按下完整的组合键，或先松开修饰键");
      const combo = $("action-hotkey").value.trim();
      if (!combo) throw new Error("请填写或录制一个快捷键，例如 Win + R");
      action.combo = combo;
    }
    slot.action = action;
  }
  return slot;
}

function firstFreeCell(slots) {
  const occupied = new Set();
  for (const slot of slots) {
    const col = Number(slot.col) || 0;
    const span = Math.max(1, Number(slot.col_span) || 1);
    for (let c = col; c < col + span; c += 1) occupied.add(`${Number(slot.row) || 0}:${c}`);
  }
  for (let row = 0; row < 200; row += 1) {
    for (let col = 0; col < COLS; col += 1) {
      if (!occupied.has(`${row}:${col}`)) return { row, col };
    }
  }
  return { row: slots.length, col: 0 };
}

function overlaps(slot, slots) {
  const col = Number(slot.col) || 0;
  const span = Math.max(1, Number(slot.col_span) || 1);
  return slots.some((other) => {
    if (other.id === slot.id || (Number(other.row) || 0) !== (Number(slot.row) || 0)) return false;
    const otherCol = Number(other.col) || 0;
    const otherSpan = Math.max(1, Number(other.col_span) || 1);
    return col < otherCol + otherSpan && otherCol < col + span;
  });
}

/** 表单里直接改列数时，同样只挤压同一行右侧相邻槽位，其他槽位不补位。 */
function fitWidthWithNeighbor(slot, slots, previous) {
  if (!previous || (Number(previous.col) || 0) !== (Number(slot.col) || 0)) return;
  const oldSpan = Math.max(1, Number(previous.col_span) || 1);
  const desired = Math.max(1, Number(slot.col_span) || 1);
  if (desired <= oldSpan) return; // 缩小后留空，不回补
  const neighbor = slots.find((item) => item.id !== slot.id
    && (Number(item.row) || 0) === (Number(slot.row) || 0)
    && (Number(item.col) || 0) === (Number(slot.col) || 0) + oldSpan);
  if (!neighbor) return;
  const neighborSpan = Math.max(1, Number(neighbor.col_span) || 1);
  const grow = Math.min(desired - oldSpan, neighborSpan - 1);
  if (grow <= 0) return;
  slot.col_span = oldSpan + grow;
  neighbor.col_span = neighborSpan - grow;
  neighbor.col = (Number(neighbor.col) || 0) + grow;
  if (currentId === neighbor.id) $("slot-cols").value = neighbor.col_span;
}

async function saveSlot() {
  if (!currentId) { note("请先在预览里点选一个槽位", "error"); return; }
  // 快捷键交给后端规范化（win+r → Win + R），同时提前暴露拼写错误
  if (!$("action-hotkey-wrap").hidden) {
    const check = await verifyHotkey($("action-hotkey").value);
    if (!check.ok) { note(`快捷键无效：${check.message}`, "error"); return; }
    setHotkeyValue(check.combo);
  }
  let slot;
  const index = layout.slots.findIndex((item) => item.id === currentId);
  try { slot = collectSlot(index >= 0 ? layout.slots[index] : null); }
  catch (err) { note(err.message, "error"); return; }
  const next = layout.slots.map((item) => ({ ...item }));
  if (index >= 0) {
    // 宽度变化不影响其他槽位位置，空出的列也不补位。
    next[index] = slot;
  } else {
    const free = firstFreeCell(next);
    slot.row = free.row;
    slot.col = free.col;
    next.push(slot);
  }
  fitWidthWithNeighbor(slot, next, index >= 0 ? layout.slots[index] : null);
  if (overlaps(slot, next)) {
    note("宽度会与其他槽位重叠，请先缩小同一行的相邻槽位", "error");
    return;
  }
  layout.slots = next;
  currentId = slot.id;
  scheduleSave("槽位已更新，已自动保存");
}

function deleteSlot(id) {
  if (!id) return;
  layout.slots = layout.slots.filter((item) => item.id !== id);
  if (currentId === id) clearSelection();
  // 删除后其他槽位保持原位置，不自动补位。
  scheduleSave("槽位已删除，已自动保存");
}

/** 拖动摆放：只改这一个槽位的格子坐标，其他槽位不动、空位保持空白。 */
function moveSlot(data) {
  if (!data || !data.id) return;
  const slot = layout.slots.find((item) => item.id === data.id);
  if (!slot) return;
  const span = Math.max(1, Number(slot.col_span) || 1);
  const row = Math.max(0, Number(data.row) || 0);
  const col = Math.max(0, Math.min(COLS - span, Number(data.col) || 0));
  if (!isAreaFree(layout.slots, row, col, span, slot.id)) {
    note("目标格子已被占用，槽位已回到原位", "error");
    syncPreview();
    return;
  }
  if (slot.row === row && slot.col === col) return;
  slot.row = row;
  slot.col = col;
  slot.row_span = 1;
  scheduleSave(`已移动到第 ${row + 1} 行第 ${col + 1} 列，已自动保存`);
}

function applyResize(data) {
  if (!data || !data.id) return;
  const target = layout.slots.find((slot) => slot.id === data.id);
  if (!target) return;
  const updates = [{ id: target.id, col: data.col, col_span: data.col_span }];
  if (data.neighbor && data.neighbor.id) {
    updates.push({ id: data.neighbor.id, col: data.neighbor.col, col_span: data.neighbor.col_span });
  }
  for (const update of updates) {
    const slot = layout.slots.find((item) => item.id === update.id);
    if (!slot) continue;
    slot.col = Math.max(0, Number(update.col) || 0);
    slot.col_span = Math.max(1, Math.min(COLS, Number(update.col_span) || 1));
    slot.row_span = 1;
    if (currentId === slot.id) $("slot-cols").value = slot.col_span;
  }
  if (overlaps(target, layout.slots)) {
    note("宽度调整与其他槽位重叠，已忽略", "error");
    syncPreview();
    return;
  }
  scheduleSave("槽位宽度已调整，已自动保存");
}

function addSlot(row = null, col = null) {
  const id = `slot_${newRequestId().slice(0, 8)}`;
  let position = { row: 0, col: 0 };
  if (row !== null && col !== null) {
    if (!isAreaFree(layout.slots, row, col, 1)) {
      note("这个格子已被占用", "error");
      return;
    }
    position = { row: Math.max(0, row), col: Math.max(0, Math.min(COLS - 1, col)) };
  } else {
    position = firstFreeCell(layout.slots);
  }
  const slot = {
    id, kind: "action", row: position.row, col: position.col, row_span: 1, col_span: 1,
    label: "新动作", icon: "NEW", confirm: false,
    action: { type: "volume_step", delta: 5 },
  };
  layout.slots = [...layout.slots, slot];
  fillForm(slot);
  scheduleSave("已添加槽位，已自动保存");
}

function scheduleSave(message) {
  saveMessage = message || "布局已自动保存";
  renderMeta();
  syncPreview();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveLayout(), 250);
}

async function saveLayout() {
  if (saving) { pendingSave = true; return; }
  saving = true;
  saveFailed = false;
  renderMeta();
  try {
    const response = await fetch("/api/config/layout", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: layout.revision, slots: layout.slots }),
    });
    if (response.status === 409) {
      const state = await (await fetch("/api/state")).json();
      layout = state;
      clearSelection();
      pendingSave = false;
      saveMessage = "";
      syncPreview();
      note("其他标签页已改过布局，已拉取最新版本", "error");
      return;
    }
    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(data.detail || data.message || "保存失败");
    }
    layout.revision = data.revision;
    renderMeta();
    syncPreview();
    if (saveMessage) note(saveMessage, "success");
    saveMessage = "";
  } catch (err) {
    saveFailed = true;
    saveMessage = "";
    note(`自动保存失败：${err.message}`, "error");
  } finally {
    saving = false;
    renderMeta();
    if (pendingSave) {
      pendingSave = false;
      saveTimer = setTimeout(() => saveLayout(), 0);
    }
  }
}

function setMode(edit) {
  if (editMode === edit) return;
  editMode = edit;
  applyPreviewSrc();
}

async function init() {
  try {
    if (typeof newRequestId !== "function" || typeof isAreaFree !== "function") {
      throw new Error("公共脚本 shared.js 未加载，请刷新页面");
    }
    const [stateResponse, configResponse] = await Promise.all([
      fetch("/api/state"), fetch("/api/config"),
    ]);
    if (stateResponse.status === 401 || configResponse.status === 401) {
      location.href = "/login";
      return;
    }
    layout = await stateResponse.json();
    config = await configResponse.json();
    $("pair-code").value = config.pair_code || "";
    $("addr").textContent = `http://${config.ip}:${config.port}/`;
    clearSelection();
    renderMeta();
    renderActivities();
    renderSession();
    refreshSession();
    setInterval(refreshSession, 5000);
    connectAdminSocket();
    applyPreviewSrc();

    window.addEventListener("message", (event) => {
      if (event.source !== preview.contentWindow || event.origin !== location.origin) return;
      const data = event.data;
      if (data && data.type === "preview_ready") { syncPreview(); return; }
      if (data && data.type === "metrics") { applyMetrics(data); return; }
      if (!editMode) return;
      if (data && data.type === "slot_select") selectSlot(data.id, false);
      else if (data && data.type === "slot_delete") deleteSlot(data.id);
      else if (data && data.type === "slot_resize") applyResize(data);
      else if (data && data.type === "slot_move") moveSlot(data);
      else if (data && data.type === "cell_add") addSlot(data.row, data.col);
    });
    preview.addEventListener("load", syncPreview);

    $("orientation-toggle").addEventListener("click", () => {
      portrait = !portrait;
      applyPreviewSrc();
    });
    $("mode-test").addEventListener("click", () => setMode(false));
    $("mode-edit").addEventListener("click", () => setMode(true));
    $("add-slot").addEventListener("click", () => addSlot());
    $("save-slot").addEventListener("click", saveSlot);
    $("delete-slot").addEventListener("click", () => deleteSlot(currentId));
    form.addEventListener("submit", (event) => { event.preventDefault(); saveSlot(); });
    $("slot-kind").addEventListener("change", syncDialogFields);
    $("action-type").addEventListener("change", () => {
      const meta = ACTION_TYPES[$("action-type").value] || {};
      if (meta.number) {
        const value = Number($("action-number").value);
        if (!Number.isFinite(value) || value < meta.min || value > meta.max) {
          $("action-number").value = $("action-type").value === "volume_set" ? "50" : "5";
        }
      }
      syncDialogFields();
    });
    const hotkeyInput = $("action-hotkey");
    hotkeyInput.addEventListener("keydown", onHotkeyKeydown);
    hotkeyInput.addEventListener("keyup", onHotkeyKeyup);
    hotkeyInput.addEventListener("input", onHotkeyInput);
    hotkeyInput.addEventListener("blur", onHotkeyBlur);
    $("hotkey-presets").addEventListener("click", (event) => {
      const chip = event.target.closest("button.chip");
      if (!chip) return;
      if (chip.dataset.prefix) {
        startHotkeyPrefix(chip.dataset.prefix.split(","));
        return;
      }
      if (!chip.dataset.combo) return;
      setHotkeyValue(chip.dataset.combo);
      hotkeyInput.focus();
    });
    $("action-hotkey-clear").addEventListener("click", () => { hotkeyValue = ""; renderHotkey(); hotkeyInput.focus(); });
    $("action-path").addEventListener("input", () => {
      syncIconPreview();
      const meta = ACTION_TYPES[$("action-type").value] || {};
      if (!meta.path) return;
      const name = appName($("action-path").value);
      if (!name) return;
      if (["", "新动作", "APP"].includes($("slot-label").value.trim())) $("slot-label").value = name;
      if (["", "NEW"].includes($("slot-icon").value.trim())) $("slot-icon").value = name.slice(0, 8).toUpperCase();
    });
    $("path-pick").addEventListener("change", async (event) => {
      const files = event.target.files || [];
      const file = files[0];
      if (!file) return;
      try {
        const response = await fetch(`/api/resolve-path?name=${encodeURIComponent(file.name)}`);
        const data = await response.json();
        if (data.path) {
          $("action-path").value = data.path;
          $("action-path").dispatchEvent(new Event("input"));
          note("已自动带入完整路径", "success");
        } else {
          $("action-path").value = file.name;
          note("未自动找到完整路径，请手动粘贴绝对路径", "info");
        }
      } catch (err) {
        note(`路径查找失败：${err.message}`, "error");
      }
    });

    $("save-pair").addEventListener("click", async () => {
      const code = $("pair-code").value.trim();
      if (!code) { note("配对码不能为空", "error"); return; }
      const response = await fetch("/api/config/pair-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      note(response.ok ? "配对码已更新，在线设备需重新配对" : "保存失败", response.ok ? "success" : "error");
      refreshSession();
    });
    $("kick-device").addEventListener("click", async () => {
      if (!session.paired || !window.confirm("确定剔除当前已配对的手机？")) return;
      const response = await fetch("/api/auth/kick", { method: "POST" });
      if (response.ok) note("已剔除手机端配对", "success");
      else note("剔除失败", "error");
      refreshSession();
    });
    $("activity-toggle").addEventListener("click", () => {
      const collapsed = $("activity-card").classList.toggle("is-collapsed");
      $("activity-toggle").setAttribute("aria-pressed", String(!collapsed));
      $("activity-card").scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    $("activity-clear").addEventListener("click", () => {
      activities = [];
      renderActivities();
    });
    $("log-open").addEventListener("click", () => {
      refreshLogs();
      clearInterval(logTimer);
      logTimer = setInterval(refreshLogs, 2000);
      logDialog.showModal();
    });
    $("log-refresh").addEventListener("click", refreshLogs);
    $("log-close").addEventListener("click", () => logDialog.close());
    logDialog.addEventListener("close", () => clearInterval(logTimer));
    $("logout").addEventListener("click", async () => {
      await fetch("/api/auth/logout", { method: "POST" });
      location.href = "/login";
    });
  } catch (err) {
    const text = `初始化失败：${err && err.message ? err.message : err}`;
    reportClientError(text);
    note(text, "error");
  }
}

init();
