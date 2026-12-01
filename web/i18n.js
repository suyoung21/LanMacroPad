/* 轻量中英切换：经典脚本，不依赖 ES module / 可选链，兼容旧手机 WebView。
 * 语言是服务端配置（config.json 的 ui_lang）：只有配置页显示切换按钮，写在「实时消息」左边，
 * 手机端与配对页只跟随、不提供入口。页面在本脚本之后加载其它脚本，动态写入的中文文本由
 * MutationObserver 自动翻译。少数不进入 DOM 的文本（如 setCustomValidity、document.title）
 * 用 LampI18n.t() 显式翻译。 */
(function () {
  "use strict";

  var STORAGE_KEY = "lamp_lang";

  /* 键是界面上出现的中文（或可独立替换的短语），值是英文。长键优先匹配。 */
  var DICT = {
    "局域网宏键盘 · 配置": "LanMacroPad · Settings",
    "手机扫码打开宏键盘的二维码": "QR code for opening the macro pad on your phone",
    "手机与电脑需在同一个网段，扫码直接打开。": "Phone and PC must be on the same network; scan to open.",
    "输入电脑上设置的配对码，本机自用，不上传。": "Enter the pairing code set on the PC. Local use only, never uploaded.",
    "与电脑配置页中的配对码保持一致。": "Must match the pairing code on the PC settings page.",
    "配对码不正确，请重新输入。": "Incorrect pairing code. Please try again.",
    "配对码不正确": "Incorrect pairing code",
    "配对失败：": "Pairing failed: ",
    "配对码（必填）": "Pairing code (required)",
    "确认配对": "Confirm pairing",
    "退出配对": "Unpair",
    "配对与安全": "Pairing & Security",
    "配对说明": "Pairing help",
    "配对": "Pairing",
    "配对码": "Pairing code",
    "已配对": "Paired",
    "当前配对：": "Paired: ",
    "当前配对：1 台 · ": "Paired: 1 device · ",
    "当前配对：0 台 · 在线：0 台（等待手机扫码配对）": "Paired: 0 devices · Online: 0 (waiting for phone pairing)",
    "等待手机扫码配对": "waiting for phone pairing",
    "是授权关系，关掉手机页面仍会保留；": "is an authorization that persists after the phone page is closed; ",
    "是手机当前是否连着服务，约 15 秒无心跳会自动断开，两者可以不一致。同一时刻只允许一台手机配对；新设备配对会自动替换旧设备，修改配对码也会让当前设备失效。": "indicates whether the phone is currently connected; it disconnects after about 15 seconds without a heartbeat. The two can differ. Only one phone can be paired at a time; pairing a new device replaces the old one, and changing the code invalidates the current device.",
    "在线": "Online",
    "离线": "Offline",
    "在线：": "Online: ",
    " 台 · ": " device(s) · ",
    "台 · ": " devices · ",
    "保存配对码": "Save pairing code",
    "剔除已配对设备": "Remove paired device",
    "确定剔除当前已配对的手机？": "Remove the currently paired phone?",
    "已剔除手机端配对": "Phone pairing removed",
    "剔除失败": "Removal failed",
    "该设备已被剔除": "This device was removed",
    "配对码已修改，请重新配对": "Pairing code changed, please pair again",
    "配对码已更新，在线设备需重新配对": "Pairing code updated; connected devices must pair again",
    "配对码不能为空": "Pairing code cannot be empty",
    "配对已被电脑端剔除": "Pairing was removed on the PC",
    "正在读取配对状态": "Reading pairing status…",
    "读取中": "Loading…",
    "读取失败：": "Read failed: ",

    "实时消息": "Live activity",
    "日志": "Log",
    "日志失败不影响页面": "Log failure does not affect the page",
    "清空": "Clear",
    "暂无消息": "No messages yet",
    "暂无日志": "No log entries",
    "暂无日志）": "No log entries)",
    "消息连接中": "Connecting to activity…",
    "实时消息已连接": "Activity connected",
    "消息连接断开，正在重连": "Activity disconnected, reconnecting…",
    "条事件": " events",
    "关闭": "Close",
    "刷新": "Refresh",
    "记录服务开启/关闭、设备连接与重连、手机或电脑预览的槽位点击以及动作执行结果；服务关闭后日志会自动清空。": "Records service start/stop, device connections and reconnects, slot taps from phone or preview, and action results. The log clears when the service stops.",
    "手机与电脑预览的点击、执行结果会显示在这里，并标注来源。": "Taps and action results from the phone and PC preview appear here, labeled with their source.",
    "未知设备": "Unknown device",
    "点击": "Tapped",
    "结果": "Result",
    "执行结果": "Action result",
    "执行失败": "Action failed",
    "未知错误": "Unknown error",
    "脚本错误：": "Script error: ",
    "未处理的异步错误：": "Unhandled async error: ",
    "初始化失败：": "Initialization failed: ",
    "公共脚本 shared.js 未加载，请刷新页面": "Shared script shared.js did not load; please refresh",
    "校验接口不可用（HTTP": "Validation API unavailable (HTTP",
    "校验失败": "Validation failed",
    "服务端错误": "Server error",

    "手机端预览（横屏）": "Phone preview (landscape)",
    "手机端预览（竖屏）": "Phone preview (portrait)",
    "手机端预览（": "Phone preview (",
    "竖屏": "portrait",
    "横屏": "landscape",
    "手机端预览": "Phone preview",
    "切换竖屏": "Switch to portrait",
    "切换横屏": "Switch to landscape",
    "预览说明": "Preview help",
    "预览模式": "Preview mode",
    "测试点击": "Test taps",
    "编辑槽位": "Edit slots",
    "画布度量读取中": "Reading canvas metrics…",
    "编辑模式 · 不执行动作": "Edit mode · actions disabled",
    "测试预览与手机端连 WebSocket，点击槽位会真正执行": "Test preview shares the phone WebSocket; taps actually run actions",
    "列": " columns",
    "行 · 容量": " rows · capacity ",
    "格 · 已用": " cells · used ",
    "格 · 单格": " cells · cell ",
    "预览是本机调试入口：即使系统锁定也允许点击，由服务端统一给出拦截结果。": "The preview is a local debugging entry: taps are allowed even when the system is locked; the server decides whether to block them.",
    "编辑模式：拖动槽位可放到任意空格子（其他槽位不动、空位不补位）；点空白格直接新建；左右边缘拖动改宽度（相邻最少 1 列）；点槽位配置，× 删除。一格 = 1×1。": "Edit mode: drag a slot to any empty cell (others stay put, gaps are not filled); click an empty cell to create; drag edges to resize (neighbor keeps at least 1 column); open slot settings, × to delete. One cell = 1×1.",
    "测试模式：点击槽位会直接在本机执行动作，实时消息会标注来源。虚线格是画布底图，一格 = 1×1。": "Test mode: tapping a slot runs the action locally, with the source shown in live activity. Dashed cells are the canvas background; one cell = 1×1.",
    "切到「编辑槽位」模式：拖动槽位可放到任意空格子，其他槽位保持原位、空位不会自动补位；点空白格可直接新建槽位；拖动槽位左右边缘改宽度（相邻槽位最小 1 列），× 删除。高度固定 1 行。": "Switch to Edit slots mode: drag a slot to any empty cell (others stay put, gaps are not filled); click an empty cell to create; drag edges to resize (neighbor keeps at least 1 column); × to delete. Height is fixed at one row.",

    "入网信息": "Network info",
    "就绪": "Ready",
    "状态与工具": "Status & tools",
    "关闭工具栏": "Close toolbar",
    "刷新页面": "Refresh page",
    "连接中": "Connecting",
    "连接中…": "Connecting…",
    "预览测试连接中": "Preview connecting…",
    "正在重连": "Reconnecting…",
    "预览测试已连接": "Preview connected",
    "服务已连接": "Service connected",
    "连接已断开，正在重连": "Connection lost, reconnecting…",
    "服务连接失败": "Service connection failed",
    "系统已锁定": "System locked",
    "系统已锁定，动作已暂停": "System locked, actions paused",
    "未连接，动作未发送": "Not connected, action not sent",
    "宏键盘": "Macro Pad",
    "宏按键": "Macro keys",
    "通知": "Notifications",
    "关闭通知": "Dismiss notification",
    "确认执行": "Confirm action",
    "确认执行「": "Confirm: ",
    "这个动作会立即在本机执行。": "This action will run immediately on this PC.",
    "取消": "Cancel",
    "执行": "Run",

    "槽位配置": "Slot settings",
    "槽位配置说明": "Slot settings help",
    "尚未选择槽位。点击左侧预览中的任意槽位开始配置。": "No slot selected. Click any slot in the preview to configure it.",
    "请先在预览里点选一个槽位": "Select a slot in the preview first",
    "添加槽位": "Add slot",
    "删除槽位": "Delete slot",
    "更新槽位": "Update slot",
    "标题": "Title",
    "图标文字": "Icon text",
    "类型": "Type",
    "动作": "Action",
    "监控": "Monitor",
    "时钟": "Clock",
    "监控指标": "Metric",
    "内存": "Memory",
    "显卡占用": "GPU usage",
    "显卡温度": "GPU temperature",
    "动作属性": "Action properties",
    "动作类型": "Action type",
    "音量增减": "Volume step",
    "亮度增减": "Brightness step",
    "音量设为": "Set volume",
    "静音切换": "Toggle mute",
    "锁屏": "Lock screen",
    "关闭窗口": "Close window",
    "键盘快捷键": "Keyboard shortcut",
    "启动程序": "Launch program",
    "运行脚本": "Run script",
    "音量变化量（-100 ~ 100）": "Volume change (-100 to 100)",
    "正数增大音量，负数减小音量。": "Positive increases volume, negative decreases it.",
    "亮度变化量（-100 ~ 100）": "Brightness change (-100 to 100)",
    "正数提高亮度，负数降低亮度；需要显示器支持 DDC/CI，或笔记本支持 WMI 亮度调节。": "Positive increases brightness, negative decreases it. Requires DDC/CI on the monitor or WMI brightness on laptops.",
    "目标音量（0 ~ 100）": "Target volume (0 to 100)",
    "直接把系统音量设为指定百分比。": "Set system volume directly to a percentage.",
    "切换系统静音状态，无需附加参数。": "Toggle system mute; no extra parameters.",
    "立即锁定 Windows 会话，无需附加参数。": "Lock the Windows session immediately; no extra parameters.",
    "向标题包含关键字的窗口发送关闭请求。": "Send a close request to windows whose title contains the keyword.",
    "模拟发送一次系统级按键：普通组合键交给当前前台窗口，Win 类热键交给 Windows 外壳处理。": "Inject one system-level keystroke: ordinary combinations go to the foreground window, Win hotkeys to the Windows shell.",
    "运行本机已存在的程序，标题和图标会从程序带入。": "Run an existing local program; title and icon are filled in automatically.",
    "运行本机已存在的脚本，可指定解释器。": "Run an existing local script with an optional interpreter.",
    "程序或脚本的完整路径": "Full path to program or script",
    "选择文件": "Choose file",
    "可从本机选择文件自动查找完整路径，也可直接粘贴路径。": "Pick a local file to resolve its full path, or paste a path directly.",
    "解释器": "Interpreter",
    "启动参数（英文逗号分隔）": "Arguments (comma separated)",
    "数值": "Value",
    "窗口标题包含": "Window title contains",
    "快捷键": "Shortcut",
    "点这里按组合键，或直接输入，如 Ctrl + F、Win + R": "Press a combination here, or type one, e.g. Ctrl + F, Win + R",
    "请填写或录制一个快捷键，例如 Win + R": "Enter or record a shortcut, e.g. Win + R",
    "名称留空时直接用组合键当标题，落在手机端也一眼看得懂": "Leave the title empty to use the combination as the title",
    "快捷键无效：": "Invalid shortcut: ",
    "请按下完整的组合键，或先松开修饰键": "Press a complete combination, or release the modifier first",
    "快捷键交给后端规范化（win+r": "The shortcut is normalized by the backend (win+r",
    "同时提前暴露拼写错误": "and typos are caught early",
    "清除": "Clear",
    "快捷键快捷输入": "Shortcut helpers",
    "点一下，再按要搭配的键": "Click once, then press the key",
    "任务管理器": "Task Manager",
    "切换窗口": "Switch window",
    "截屏": "Screenshot",
    "点「Win + ": "Click Win + ",
    "」后待补主键的前缀，如 [": " to prefix a pending key, e.g. [",
    "」再按一个键，就能配出浏览器捕获不到的 Win 组合键（如 Win + R）；也可以直接手输，或在前台按住组合键捕获。": " then press a key to configure Win combinations the browser cannot capture (e.g. Win + R). You can also type it directly.",
    "占列数（1-8）": "Column span (1-8)",
    "也可在预览里拖动槽位左右边缘调整；高度固定 1 行，相邻槽位最少保留 1 列。": "Also draggable in the preview. Height is fixed at one row; neighbors keep at least 1 column.",
    "表单里直接改列数时，同样只挤压同一行右侧相邻槽位，其他槽位不补位。": "Changing the span here also squeezes only the neighbor to the right; other slots do not move.",
    "执行前二次确认": "Confirm before running",
    "监控槽位显示采样值，无需执行前确认。": "Monitor slots show sampled values and need no confirmation.",
    "时钟槽位直接显示本机时间，无需附加属性。": "Clock slots show the local time and need no extra properties.",
    "例如 -5 或 5": "e.g. -5 or 5",
    "顶部「更新 / 删除」只在选中槽位时可用。": "Update / Delete above are enabled only when a slot is selected.",
    "超出范围": "Out of range",
    "请填写窗口标题关键字": "Enter a window title keyword",
    "请填写程序或脚本的完整路径": "Enter the full path to a program or script",
    "新动作": "New action",
    "拖动调整": "Drag to resize",
    "左": "left",
    "右": "right",
    "侧宽度": " edge",
    "已释放": "Released",
    "不支持捕获": "Capture not supported",
    "这个位置放不下，已回到原位": "Does not fit here; returned to original position",
    "这个格子已被占用": "This cell is occupied",
    "目标格子已被占用，槽位已回到原位": "Target cell is occupied; slot returned to original position",
    "缩小后留空，不回补": "Left empty after shrinking; not refilled",
    "宽度变化不影响其他槽位位置，空出的列也不补位。": "Resizing does not move other slots, and freed columns stay empty.",
    "宽度会与其他槽位重叠，请先缩小同一行的相邻槽位": "Width overlaps another slot; shrink the neighbor first",
    "宽度调整与其他槽位重叠，已忽略": "Resize overlaps another slot and was ignored",
    "槽位宽度已调整，已自动保存": "Slot width changed, auto-saved",
    "槽位已更新，已自动保存": "Slot updated, auto-saved",
    "槽位已删除，已自动保存": "Slot deleted, auto-saved",
    "已添加槽位，已自动保存": "Slot added, auto-saved",
    "布局已自动保存": "Layout auto-saved",
    "自动保存": "Auto-saved",
    "保存中": "Saving…",
    "自动保存失败": "Auto-save failed",
    "自动保存失败：": "Auto-save failed: ",
    "保存失败": "Save failed",
    "删除后其他槽位保持原位置，不自动补位。": "Other slots stay in place after deletion; gaps are not filled.",
    "拖动摆放：只改这一个槽位的格子坐标，其他槽位不动、空位保持空白。": "Dragging changes only this slot's cell; other slots stay put and gaps remain empty.",
    "已移动到第": "Moved to row ",
    "行第": ", column ",
    "列，已自动保存": ", auto-saved",
    "个槽位 · ": " slots · ",
    "其他标签页已改过布局，已拉取最新版本": "Another tab changed the layout; latest version loaded",
    "已自动带入完整路径": "Full path filled in automatically",
    "未自动找到完整路径，请手动粘贴绝对路径": "Full path not found; please paste an absolute path",
    "路径查找失败：": "Path lookup failed: ",

    "已收到点击，正在执行": "Click received, executing",
    "电脑预览已连接（点击可直接测试）": "PC preview connected (tap to test)",
    "电脑预览已断开": "PC preview disconnected",
    "手机端已连接": "Phone connected",
    "手机端已重新连接": "Phone reconnected",
    "手机端连接断开": "Phone disconnected",
    "服务已启动：": "Service started: ",
    "服务已关闭": "Service stopped",
    "收到关闭指令，服务正在停止": "Shutdown requested, service stopping",
    "手机已配对：": "Phone paired: ",
    "新设备已替换旧配对：": "New device replaced old pairing: ",
    "已在电脑端剔除设备：": "Device removed on PC: ",
    "WebSocket 连接异常：": "WebSocket connection error: ",
    "未知消息类型": "Unknown message type",
    "未配对": "Not paired",
    "槽位不存在": "Slot not found",
    "缺少 request_id": "Missing request_id",
    "配对码已修改，在线设备需重新配对": "Pairing code changed, connected devices must pair again",
    "配置已被其他标签页修改，请刷新页面后重试": "Layout changed in another tab; refresh and retry",
    "仅本机可以关闭服务": "Only localhost can stop the service",
    "仅本机可以剔除设备": "Only localhost can remove the device",
    "前端": "Admin",
    "手机": "Phone",
    "电脑": "PC",
    "电脑预览": "PC preview",
    "执行成功：": "Succeeded: ",
    "执行失败：": "Failed: ",
    "点击：": "Tapped: ",
    "已锁屏": "Screen locked",
    "已切换静音": "Mute toggled",
    "当前系统不支持音量控制": "Volume control is not available on this system",
    "当前显示器不支持亮度调节（请开启 DDC/CI，或使用笔记本内置屏）": "Brightness control is not available (enable DDC/CI or use a laptop panel)",
    "槽位没有配置动作": "Slot has no action configured",
    "没有填写程序或脚本路径": "No program or script path entered",
    "不支持的动作类型": "Unsupported action type",
    "找不到文件：": "File not found: ",
    "文件不存在": "File does not exist",
    "亮度 %": "Brightness ",
    "音量 %": "Volume ",
    "运行环境：非 Windows 系统，按键与音量类动作不可用": "Environment: non-Windows system, key and volume actions unavailable",
    "运行环境：服务进程 ": "Environment: service process ",
    "权限探测失败（不影响普通动作）": "privilege probe failed (normal actions still work)",
    "；当前没有前台窗口": "; no foreground window",
    "；当前前台进程权限读不到": "; foreground process privilege unavailable",
    "；当前前台 ": "; foreground ",
    "｜注意：前台权限高于服务，快捷键类动作会被 Windows 拦截": " | Note: foreground integrity is higher than the service; Windows will block injected keys",
    "请以管理员身份重新启动本服务，或先把焦点切到普通窗口再点。": "Restart this service as administrator, or focus a normal window first.",
    "当前前台窗口": "Foreground window ",
    "的权限高于本服务，Windows 会丢弃模拟按键。": " has higher integrity than this service; Windows will drop injected keys.",
    "完整性）": " integrity)",
    "前台进程的完整性级别严格高于本服务时，UIPI 会丢弃模拟按键。": "When the foreground process has higher integrity, UIPI drops injected keys.",
    "不受信任": "Untrusted",
    "普通用户": "Standard user",
    "管理员": "Administrator",
    "系统": "System",
    "时间": "Time",
    "显卡": "GPU",
    "静音": "Mute",
    "音量 +": "Volume +",
    "音量 −": "Volume −"
  };

  var KEYS = Object.keys(DICT).sort(function (a, b) { return b.length - a.length; });

  /* 只有配置页有切换入口；手机端和配对页跟随配置页的设置，不显示按钮。 */
  var IS_ADMIN = /^\/admin\/?$/.test(window.location.pathname);
  var current = readCache();
  var userPicked = false;

  function readCache() {
    var saved = null;
    try { saved = window.localStorage.getItem(STORAGE_KEY); } catch (e) { /* 隐私模式 */ }
    return saved === "en" ? "en" : "zh";
  }

  /* 本地缓存只用于首屏避免闪烁，真正生效的值来自服务端。 */
  function cacheLang(lang) {
    current = lang === "en" ? "en" : "zh";
    try { window.localStorage.setItem(STORAGE_KEY, current); } catch (e) { /* 忽略 */ }
  }

  function currentLang() { return current; }

  function t(text) {
    if (current !== "en" || typeof text !== "string") return text;
    var result = text;
    for (var i = 0; i < KEYS.length; i++) {
      if (result.indexOf(KEYS[i]) >= 0) result = result.split(KEYS[i]).join(DICT[KEYS[i]]);
    }
    return result;
  }

  function translateValue(node, attr) {
    var raw = attr ? node.getAttribute(attr) : node.nodeValue;
    if (!raw || !/[\u4e00-\u9fff]/.test(raw)) return;
    var key = "__lampRaw" + (attr ? "_" + attr : "");
    if (node[key] === undefined) node[key] = raw;
    var translated = t(node[key]);
    if (translated === raw) return;
    if (attr) node.setAttribute(attr, translated);
    else node.nodeValue = translated;
  }

  function restoreValue(node, attr) {
    var key = "__lampRaw" + (attr ? "_" + attr : "");
    if (node[key] === undefined) return;
    if (attr) node.setAttribute(attr, node[key]);
    else node.nodeValue = node[key];
  }

  var ATTRS = ["title", "aria-label", "placeholder", "alt"];

  function walk(node, en) {
    if (!node) return;
    if (node.nodeType === 3) {
      if (en) translateValue(node, null); else restoreValue(node, null);
      return;
    }
    if (node.nodeType !== 1) return;
    /* 脚本/样式/用户输入的内容不能碰，否则会改坏代码或用户数据 */
    if (node.tagName === "SCRIPT" || node.tagName === "STYLE" || node.tagName === "TEXTAREA") return;
    if (node.hasAttribute && node.hasAttribute("data-i18n-skip")) return;
    for (var i = 0; i < ATTRS.length; i++) {
      if (en) translateValue(node, ATTRS[i]); else restoreValue(node, ATTRS[i]);
    }
    for (var j = 0; j < node.childNodes.length; j++) walk(node.childNodes[j], en);
  }

  var TITLES = {
    "/": ["宏键盘", "Macro Pad"],
    "/admin": ["配置 · 宏键盘", "Settings · Macro Pad"],
    "/login": ["配对 · 宏键盘", "Pairing · Macro Pad"]
  };

  function apply(lang) {
    current = lang === "en" ? "en" : "zh";
    var en = current === "en";
    walk(document.body, en);
    document.documentElement.setAttribute("lang", en ? "en" : "zh-CN");
    var title = TITLES[window.location.pathname] || TITLES["/"];
    document.title = en ? title[1] : title[0];
    var btn = document.getElementById("lamp-lang-toggle");
    if (btn) {
      btn.textContent = en ? "中" : "EN";
      btn.setAttribute("aria-label", en ? "Switch to Chinese" : "Switch to English");
      btn.title = en ? "Switch to Chinese" : "Switch to English";
    }
    var event;
    try { event = new CustomEvent("lamp:langchange", { detail: { lang: current } }); }
    catch (e) { event = document.createEvent("CustomEvent"); event.initCustomEvent("lamp:langchange", false, false, { lang: current }); }
    window.dispatchEvent(event);
  }

  /* 切换语言：记住本地缓存并立即重绘。配置页另外把设置写回服务端。 */
  function setLang(lang) {
    cacheLang(lang);
    apply(current);
  }

  function pushLang(lang) {
    if (!IS_ADMIN) return;
    try {
      var request = fetch("/api/lang", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ lang: lang })
      });
      if (request && request["catch"]) request["catch"](function () { /* 服务未启动时忽略 */ });
    } catch (e) { /* 忽略 */ }
  }

  /* 手机端 / 配对页 / 配置页首屏都以服务端设置为准。 */
  function syncFromServer() {
    var request;
    try { request = fetch("/api/lang", { credentials: "same-origin", cache: "no-store" }); }
    catch (e) { return; }
    if (!request || !request.then) return;
    request.then(function (response) {
      return response.ok ? response.json() : null;
    }).then(function (data) {
      if (userPicked) return; /* 用户刚点过按钮，别把新选择盖回旧值 */
      if (!data || (data.lang !== "en" && data.lang !== "zh")) return;
      if (data.lang === current) return;
      cacheLang(data.lang);
      apply(current);
    })["catch"](function () { /* 忽略 */ });
  }

  function addButton() {
    if (!IS_ADMIN) return;
    var host = document.querySelector(".head-actions");
    if (!host || document.getElementById("lamp-lang-toggle")) return;
    var btn = document.createElement("button");
    btn.id = "lamp-lang-toggle";
    btn.type = "button";
    btn.className = "btn btn-small lang-toggle";
    btn.setAttribute("data-i18n-skip", "");
    btn.textContent = current === "en" ? "中" : "EN";
    btn.title = current === "en" ? "Switch to Chinese" : "Switch to English";
    btn.setAttribute("aria-label", btn.title);
    btn.onclick = function () {
      var next = current === "en" ? "zh" : "en";
      userPicked = true;
      setLang(next);
      pushLang(next);
    };
    /* 与「实时消息」同一排，放在它左边 */
    var anchor = document.getElementById("activity-toggle");
    if (anchor && anchor.parentNode === host) host.insertBefore(btn, anchor);
    else host.appendChild(btn);
  }

  function boot() {
    addButton();
    apply(current);
    /* 同源的 iframe / 其它标签页切换语言时同步跟随 */
    window.addEventListener("storage", function (event) {
      if (event.key === STORAGE_KEY) apply(readCache());
    });
    syncFromServer();
    if (window.MutationObserver) {
      var observer = new MutationObserver(function (mutations) {
        if (current !== "en") return;
        for (var i = 0; i < mutations.length; i++) {
          var m = mutations[i];
          for (var j = 0; j < m.addedNodes.length; j++) walk(m.addedNodes[j], true);
          if (m.type === "characterData") walk(m.target, true);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    }
  }

  window.LampI18n = { t: t, apply: apply, setLang: setLang, current: currentLang };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
