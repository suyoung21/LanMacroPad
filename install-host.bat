@echo off
setlocal EnableExtensions
rem 以管理员身份运行：注册「登录时自启」计划任务 + 放行防火墙。
rem 路径全部相对本目录、解释器取自 LAMP_PYTHON / .venv / 系统 PATH，换机器不用改。
cd /d "%~dp0"

net session >nul 2>&1
if errorlevel 1 (
  echo [错误] 需要管理员权限：右键本文件，选择「以管理员身份运行」。
  pause
  exit /b 1
)

set "PYW="
if exist ".venv\Scripts\pythonw.exe" set "PYW=%~dp0.venv\Scripts\pythonw.exe"
if not defined PYW call :probe py -3
if not defined PYW call :probe python
if not defined PYW call :probe python3
if not defined PYW (
  echo [错误] 没有找到 Python。请先双击 run.bat 完成一次初始化（自动创建 .venv 并安装依赖）。
  pause
  exit /b 1
)

set "PORT=8765"
if exist "data\config.json" call :readport

echo 使用解释器：%PYW%
schtasks /create /tn "LanMacroPad" /tr "\"%PYW%\" \"%~dp0server.py\"" /sc onlogon /rl limited /f
if errorlevel 1 (
  echo [错误] 创建计划任务失败。
  pause
  exit /b 1
)

netsh advfirewall firewall delete rule name="LanMacroPad" >nul 2>&1
netsh advfirewall firewall add rule name="LanMacroPad" dir=in action=allow protocol=TCP localport=%PORT% >nul 2>&1
if errorlevel 1 (
  echo [提示] 防火墙规则添加失败，请手动放行 TCP %PORT%。
) else (
  echo 已放行防火墙入站 TCP %PORT%。
)

echo.
echo 已配置登录时自动启动。
echo 取消自启：schtasks /delete /tn "LanMacroPad" /f
pause
exit /b 0

:probe
rem 用 PATH 上的候选解释器问出真实路径，并换算成同目录的 pythonw.exe（无控制台窗口）。
for /f "delims=" %%I in ('%* -c "import sys;print(sys.executable)" 2^>nul') do call :accept "%%I"
exit /b 0

:accept
if defined PYW exit /b 0
set "P=%~1"
if /i "%P:~-10%"=="python.exe" set "P=%P:python.exe=pythonw.exe%"
if not exist "%P%" set "P=%~1"
set "PYW=%P%"
exit /b 0

:readport
for /f "delims=" %%P in ('powershell -NoProfile -Command "try{(Get-Content -Raw 'data\config.json' | ConvertFrom-Json).port}catch{8765}"') do set "PORT=%%P"
exit /b 0
