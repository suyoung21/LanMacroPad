# LanMacroPad

> Language: [中文](README.md) | **English**

> **AI-generated notice**: The initial code, documentation, and UI of this project were generated with the help of an AI assistant (WorkBuddy / Hunyuan), then verified, adjusted, and maintained locally by the author. Please review the code, security notes, and license before redistribution. See [Generation Notice](#9-generation-notice).

Turn your phone into a macro keypad for your PC. Run a small service on the computer, scan a QR code in your phone's browser, and tap buttons to control volume, screen brightness, screen lock, program launches, and keyboard shortcuts — while watching CPU / memory / GPU usage.

- Runs entirely on your LAN. No cloud service, no public IP required.
- Lays out buttons visually on the `/admin` page: drag to place, drag edges to resize, click an empty cell to create.
- Layout changes are saved automatically and synced to the phone in real time. Tapping a slot runs the action on the PC.
- Language is switched from the button group at the top of the admin page and stored on the server; the phone and pairing pages follow it automatically and show no switch of their own.
- Plain HTML / CSS / JavaScript on the front end with no build step; FastAPI on the back end.

---

## Table of Contents

- [1. Quick Start](#1-quick-start)
- [2. Admin Page](#2-admin-page)
- [3. Action Types](#3-action-types)
- [4. Keyboard Shortcuts](#4-keyboard-shortcuts)
- [5. Security & Limitations](#5-security--limitations)
- [6. Project Structure](#6-project-structure)
- [7. Packaging & Distribution](#7-packaging--distribution)
- [8. FAQ](#8-faq)
- [9. Generation Notice](#9-generation-notice)
- [10. License](#10-license)

---

## 1. Quick Start

### 1.1 Requirements

| Item | Requirement |
| --- | --- |
| OS | Windows 10 / 11 (volume, screen lock, and window control depend on `pywin32` and `pycaw`) |
| Python | 3.11+ (3.11 / 3.12 / 3.13 recommended) |
| Network | Phone and PC on the same LAN / WiFi, with AP isolation disabled |
| Browser | Modern mobile Chrome / Safari / Edge. The front end is written as classic scripts for compatibility with older system WebViews; it does not rely on ES modules, optional chaining, or `dvh`. |

All dependencies come from PyPI; see `requirements.txt`:

| Package | Purpose | Required |
| --- | --- | --- |
| `fastapi` | HTTP API framework | Yes |
| `uvicorn[standard]` | ASGI server | Yes |
| `itsdangerous` | Signed sessions (pairing cookie) | Yes |
| `psutil` | CPU / memory sampling | Yes |
| `pycaw` | Volume control | Yes |
| `pywin32` | Window lookup, shortcut parsing, program icons, volume interfaces | Yes |
| `nvidia-ml-py` | GPU usage and temperature | No (skipped when no NVIDIA GPU is present) |
| `qrcode` | Pairing QR code | Yes |
| `Pillow` | Extracting program icons | Yes |

`pycaw` brings in `comtypes` automatically. The whole set is about 19 MB.

### 1.2 Starting the service

From the project root:

```bat
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe server.py
```

You can also just double-click `run.bat`. The scripts contain no hardcoded machine paths and look for a Python interpreter in this order:

| Order | Source |
| --- | --- |
| 1 | The `python.exe` pointed to by the `LAMP_PYTHON` environment variable |
| 2 | `.venv\Scripts\python.exe` in the project directory |
| 3 | `py -3` (official Python launcher) |
| 4 | `python` / `python3` (depending on `PATH`) |

Once an interpreter is found, `.venv` is created and dependencies are installed if missing (requires internet the first time, about 1–3 minutes). The service is then started in the background with `pythonw.exe`.

Two ways to set `LAMP_PYTHON`:

```bat
:: current command prompt only
set "LAMP_PYTHON=C:\Python311\python.exe"

:: permanently (user-level environment variable)
setx LAMP_PYTHON "C:\Python311\python.exe"
```

After startup:

- Phone: `http://<PC-LAN-IP>:8765/`
- Admin page: `http://127.0.0.1:8765/admin` (loopback needs no pairing)
- Stop: double-click `stop.bat`, or send `POST /api/shutdown` (localhost only)

### 1.3 Pairing a phone

1. Start the service and open `/admin` in the PC browser.
2. The "Network Info" panel on the left shows a QR code and `http://192.168.x.x:8765/`. Scan it with the phone.
3. On first open, the phone is redirected to a login page. Enter the **pairing code**. The default is `change-me-2026` — change it immediately under `/admin` → "Pairing & Security".
4. Only one phone can be paired at a time. Pairing a new device replaces the old one; you can also click "Remove paired device" on the admin page. Changing the pairing code immediately invalidates the paired device.

> "Paired" means an authorization that persists after the phone page is closed. "Online" means the phone's WebSocket is currently connected. The phone sends a heartbeat every 5 seconds and the server disconnects after 15 seconds of silence. Seeing "1 paired · offline" is therefore normal; to clear the authorization, click "Remove paired device".

---

## 2. Admin Page

### 2.1 Phone preview

The preview shows exactly what the phone sees, laid out on an 8-column grid. One cell is 1×1 and always square (its size is computed from the window width). Dashed cells are the canvas background, useful for judging how much space is left. Below the preview you get live "columns × rows · capacity · used · cell size" metrics.

Three controls at the top right of the preview:

| Control | Behavior |
| --- | --- |
| Edit slots (default) | Click a slot to select and edit it; drag to place it; click an empty cell to create a slot there; drag its left/right edge to resize; click `×` to delete |
| Test taps | Clicking a slot actually runs the action on this PC, just like a phone tap; live messages are labeled with their source |
| Switch portrait / landscape | Changes the preview orientation |

### 2.2 Placement rules

- A slot can be placed in any empty cell. **Other slots do not shift to fill gaps** — vacated cells stay empty.
- While dragging, a drop hint is shown: blue means valid, red means conflict; releasing over a conflict snaps the slot back.
- Dragging a left/right edge changes the width: only the immediately adjacent slot is squeezed (always keeping at least one column), or, if there is empty space to the right, the slot expands up to the next slot's boundary.
- Height is fixed at one row; resizing height is not supported yet.
- Every change (placement, width, add/delete, properties) is **saved automatically** and synced to the phone. The footer shows `revision N · slot count · Auto-saved`, and also reports saving or failure states.

### 2.3 Slot properties

- **Title / icon text**: the large label and small tag shown on the phone.
- **Type**: action / monitor / clock.
- **Column span**: can also be changed by dragging the edge in the preview.
- **Confirm before running**: the phone shows a confirmation dialog first, useful for locking the screen or launching programs.

Hover over the `?` icon after a section title for detailed help. Short status information such as pairing state and monitoring metrics stays visible.

---

## 3. Action Types

| Type | Parameters | Description |
| --- | --- | --- |
| Volume step | `delta`, -100 to 100 | Add to or subtract from the current volume, e.g. -5 / +5 |
| Brightness step | `delta`, -100 to 100 | Add to or subtract from the current screen brightness, e.g. -10 / +10 |
| Set volume | `level`, 0 to 100 | Set system volume directly to a percentage |
| Toggle mute | None | Toggle system mute |
| Lock screen | None | Lock the Windows session immediately (confirmation recommended) |
| Close window | `title_contains` | Send a close request to windows whose title contains the keyword |
| Launch program | `path`, `args` | Run an existing local exe; title and icon can be filled in automatically |
| Run script | `path`, `interpreter`, `args` | Interpreter: pythonw / python / powershell / cmd |
| Keyboard shortcut | `combo` | Inject a system-level keystroke, delivered by Windows to the foreground window or shell |

Brightness control uses the monitor's DDC/CI first (external monitors may need it enabled in the OSD menu) and falls back to the WMI interface commonly available on laptops. If neither interface is provided — as on some desktop monitors, driver setups, or VMs — the action returns "the current display does not support brightness adjustment".

**Monitor and clock slots**

- Metrics: CPU, memory, GPU usage, GPU temperature.
- GPU usage prefers NVIDIA NVML; without NVIDIA drivers it falls back to the Windows "GPU Engine" performance counters (aggregated across adapters, capped at 100%), so integrated and AMD graphics also report values.
- A clock slot shows the PC's local time directly; no action is needed.

---

## 4. Keyboard Shortcuts

### 4.1 How to record one

- Click into the "Shortcut" input and just press the keys (`Ctrl + F`, `Ctrl + Shift + S`, `F5`). Pressing `Win` alone is recorded as `Win`.
- You can also type it manually: `Win+R`, `ctrl+shift+esc`, and `win + e` are all accepted and normalized to `Win + R` style on save.
- For the `Win + …` button below the input: **click the button first** so the input becomes `Win + `, then press one key (e.g. `R`). The browser cannot receive a complete `Win + R` (the shell consumes it), so this two-step method is required. Press Backspace or Esc to discard.
- The other three buttons (`Ctrl + Shift + Esc`, `Alt + Tab`, `PrintScreen`) fill in the combination with one click.
- Supported: Ctrl / Shift / Alt / Win combined with letters, digits, F1–F24, Enter / Tab / Space / arrow keys / Home / End / PgUp / PgDn / Del / Ins, plus volume and media keys. A lone `Win` opens the Start menu.

### 4.2 What happens after sending

- The service uses Windows `SendInput` to write the keystroke into the **system input queue**, the same path as a real keyboard. It does not post messages to a window or change focus.
- Ordinary combinations (`Ctrl + F`, `F5`) are handled by the **current foreground window**, so bring the target window forward first.
- System hotkeys such as `Win + letter` are handled by the **Windows shell (Explorer)** and do not depend on which window is in front.
- Modifiers and the main key are sent **in a single call** (Win combinations are split into three stages with a wait for the shell to acknowledge Win), so hotkey matching never sees a half-pressed state.
- A "release all keys" cleanup runs before and after each send, so an exception cannot leave a stuck modifier.

### 4.3 When a shortcut cannot be sent

- `Ctrl + Alt + Del` is the Secure Attention Sequence (SAS), captured by winlogon in the kernel. **No program can simulate it.**
- `Win + L` can be sent, but the screen locks immediately with no intermediate state to verify. Use the dedicated "Lock screen" action instead.
- If the foreground window runs elevated while the service does not, UIPI drops the input. The service writes both integrity levels to the "Log" panel at startup; when you see "foreground integrity higher than service", restart the service as administrator.
- Some games and full-screen programs read devices directly through DirectInput / RawInput and ignore `SendInput`; anti-cheat software usually blocks injected input as well.
- No input queue is available while the screen is locked, on the UAC secure desktop, after an RDP disconnect, or when the service runs in session 0 (registered as a Windows service), so keystrokes will not land.

---

## 5. Security & Limitations

- The service listens on `0.0.0.0:8765` by default. **LAN use only — do not expose it to the public internet.** Use a long, random pairing code.
- Pairing uses a signed cookie with a 30-day lifetime. Only one phone may hold a valid session at a time.
- All actions come from the layout saved in `/admin`; the server does not trust action types reported by the front end. Read/write endpoints require either a paired session or a loopback address.
- The phone triggers actions over WebSocket; the server re-checks the screen-lock state and rejects execution while locked.
- Known limitations: slot height is fixed at one row; keeping the screen awake requires HTTPS (Wake Lock is unavailable in insecure contexts) and is not implemented in this version; shortcuts are subject to Windows UIPI and cannot simulate the SAS.

---

## 6. Project Structure

```text
macro-pad/
├─ server.py                 FastAPI entry point: pages, REST, WebSocket, QR code
├─ app/
│  ├─ state.py               Config/layout I/O (atomic writes, revision conflicts, layout validation)
│  ├─ auth.py                Pairing code + signed cookie, single session
│  ├─ actions.py             Action dispatch (lock check → validation → worker thread)
│  ├─ hotkey.py              Shortcut string parsing (pure logic, independently testable)
│  ├─ ws.py                  WebSocket connection manager
│  ├─ lock_state.py          Session lock detection
│  └─ adapters/
│     ├─ windows_ctl.py      Processes, windows, volume, brightness, SendInput
│     ├─ monitor.py          CPU / memory / GPU sampling
│     ├─ app_icon.py         Extracting icons from executables
│     └─ elevation.py        Process privilege / integrity level checks
├─ web/                      Front end (plain JS + CSS, no build step)
│  ├─ index.html / app.js    Phone page
│  ├─ admin.html / admin.js  Admin page
│  ├─ login.html             Pairing page
│  ├─ i18n.js                Language switch, dictionary, dynamic text translation
│  ├─ shared.js              Shared rendering and grid algorithm
│  └─ app.css                Shared styles
├─ data/                     Generated at runtime, gitignored — do not commit
│  ├─ config.json            Pairing code, port, secret
│  ├─ layout.json            Slot layout + revision
│  ├─ server.log             Current run's log
│  └─ server.pid             PID (used by the stop script)
├─ packaging/                Distribution templates: start / stop / autostart / notes / zip script
├─ 打包.bat                  Builds the distributable archive
└─ run.bat / stop.bat        Local start/stop scripts
```

Main fields in `data/config.json`:

| Field | Description |
| --- | --- |
| `pair_code` | Phone pairing code; `change-me-2026` on first launch — change it |
| `session_secret` | Randomly generated on first launch, used to sign cookies; changing it invalidates paired devices |
| `host` / `port` | Listen address and port, default `0.0.0.0:8765` |
| `volume_step` | Default step when "Volume step" has no `delta` |
| `brightness_step` | Default step when "Brightness step" has no `delta` |
| `ui_lang` | UI language, `zh` or `en`; written by the admin button, followed by the phone and pairing pages |
| `allowed_paths` | Legacy whitelist, no longer used for validation; kept for old config files |

Deleting the `data/` directory restores the factory layout (a new pairing code and secret are generated).

---

## 7. Packaging & Distribution

Double-click **`打包.bat`** in the project root. It produces:

```text
dist/
├─ LanMacroPad/                     ready-to-run portable directory
└─ 局域网宏键盘_YYYYMMDD.zip         archive to share with others
```

The archive contains `server.py`, `app/`, `web/`, `requirements.txt`, `README.md`, `README_en.md`, plus recipient-facing `启动.bat`, `停止.bat`, `开机自启.bat`, and `使用说明.txt`.

It never packages `data/` (pairing code, secret, layout, logs), `.venv/`, `__pycache__/`, `packaging/`, the developer start/stop scripts, or test artifacts. Recipients generate their own configuration on first run.

**The recipient installs dependencies over the internet**: the archive contains only the program (about 90 KB). The first `启动.bat` run creates `.venv` and runs `pip install -r requirements.txt`, which needs PyPI access, takes about 1–3 minutes, and downloads roughly 19 MB. Later starts are instant. For a fully offline PC, place a `wheels\` folder next to the program to install with `--no-index`.

The packaging script uses only Windows built-in `robocopy` and PowerShell (`packaging/zip.ps1`) — **no Python installation is needed** to run it. Chinese filenames inside the zip carry the UTF-8 flag, so File Explorer and 7-Zip extract them correctly.

### Optional environment variables

| Variable | Purpose | Default behavior |
| --- | --- | --- |
| `LAMP_PYTHON` | `python.exe` used to create `.venv`; highest priority | Tries `.venv` → `py -3` → `python` → `python3` |
| `LAMP_SEARCH_ROOTS` | Extra directories for the admin page's "find program by name", semicolon-separated, e.g. `C:\Tools;D:\Tools` | Searches Desktop, Downloads, Documents, the user profile, `Program Files`, and `System32` |
| `LAMP_NO_BROWSER` | Any value disables opening the browser on startup | Opens `/admin` automatically |

---

## 8. FAQ

**The phone cannot open the page**
Check that both devices are on the same WiFi; use the PC's LAN IP (shown in the admin page's "Network Info"), not `127.0.0.1`; allow inbound TCP 8765 for Python in Windows Firewall. Some routers enable "AP isolation", which blocks device-to-device traffic.

**The page opens but there are no slot buttons, only a background**
Older WebViews fail to parse ES modules / optional chaining. The front end now uses classic scripts and avoids hard dependencies on `?.`, `??`, and `dvh`. If it still happens, click the status dot at the top right → "Refresh page", and make sure the browser is not forced into "desktop site" mode.

**The WiFi changed / the IP changed**
The address changes with it — just scan the QR code again. It is generated from the current LAN IP.

**Port already in use**
Edit `port` in `data/config.json` and restart; the phone URL changes accordingly.

**GPU usage stays N/A**
Check the driver. When NVML is unavailable the service falls back to performance counters, which usually produce a value within tens of seconds because two samples are needed.

**Shortcuts do nothing**
Three checks: ① look at the beginning of the "Log" for `service process … foreground …` — if it says the foreground integrity is higher than the service, restart the service as administrator; ② check whether action results say `denied`; ③ for `Win + letter`, verify the notation (it is normalized on save) and that the hotkey is not grabbed by an IME, graphics driver, or screenshot tool.

**How do I run the service as administrator?**
Right-click `run.bat` (or `启动.bat` in the archive) → "Run as administrator". To make autostart elevated too, run `开机自启.bat` once as administrator, then open Task Scheduler → `LanMacroPad` → Properties → check "Run with highest privileges". Even when elevated, the phone can only run actions saved in `/admin`.

**Why can't Ctrl + Alt + Del be sent?**
It is the Secure Attention Sequence. Windows only accepts it from a physical keyboard and filters injected `SendInput` events at the kernel level. This is a system security design, not a bug in this project.

**Win + L locks immediately — how can I verify the shortcut path?**
Use `Win + D` (show desktop) or `Win + E` (File Explorer). They follow the same code path, with a different system response.

**"Launch program" reports failure**
Check the "Log": ① `File not found: C:\...` — the exe path changed, pick the file again; ② `Launch failed: … (program requires administrator)` — the service retries through the shell, just confirm the UAC prompt; ③ `Opened xxx with the system` — the target is not an exe and was handed to the shell; `.lnk` files are resolved to the real program. On save, bare file names, quoted paths, and `%ProgramFiles%` are resolved to absolute paths, so `notepad.exe` and `chrome` work too (PATH and registry App Paths are searched).

**Does the first launch need internet?**
Yes. The archive contains only the program (about 90 KB); the first launch downloads roughly 19 MB of dependencies from PyPI into `.venv`. After that, no internet is needed. On an offline PC, prepare wheels on a connected machine:

```bat
:: on a connected PC (Python version must match the target)
pip download -r requirements.txt -d wheels

:: copy the whole wheels folder into the program directory on the target
```

`启动.bat` prefers offline installation when a sibling `wheels\` folder exists and falls back to online installation on failure.

**How do I start it at login?**
Right-click `开机自启.bat` → "Run as administrator"; it creates a logon-triggered scheduled task and adds a firewall rule.

**It fails after copying to another PC or another Windows user**
No paths are hardcoded — just double-click `run.bat` (or `启动.bat` in the archive). If Python cannot be found, install it with "Add python.exe to PATH" checked, or set `LAMP_PYTHON`. You can delete `.venv` to have it rebuilt.

**"Find program by name" cannot find my app**
By default only Desktop, Downloads, Documents, the user profile, `Program Files`, and `System32` are searched. Set `LAMP_SEARCH_ROOTS` for other drives, or paste the full path into the field.

**Where are the logs?**
`data/server.log` keeps only the current run. The "Log" dialog on the admin page shows recent execution details.

---

## 9. Generation Notice

- The initial version of this project's code, README, front-end pages, and documentation was **generated by an AI assistant (WorkBuddy / Hunyuan)**.
- The author verified installation, runtime behavior, browser compatibility, auto-save, privilege hints, shortcuts, and packaging in a real Windows environment, and refined the UI and documentation over several rounds.
- AI-generated content may contain omissions or defects. Users should review the source, evaluate security themselves, and comply with the attached license.
- This project contains no cloud-service credentials, remote-control backdoor, or telemetry. All data stays in the local `data/` directory.

---

## 10. License

This project is released under the **MIT License**. See `LICENSE` at the repository root.

Please open a GitHub Issue for bugs or improvement suggestions.
