@echo off
setlocal
cd /d "%~dp0"

net session >nul 2>&1
if errorlevel 1 (
  echo 需要管理员权限：请右键本文件，选择「以管理员身份运行」。
  pause
  exit /b 1
)

if not exist ".venv\Scripts\pythonw.exe" (
  echo 请先双击「启动.bat」完成首次安装，再运行本脚本。
  pause
  exit /b 1
)

set "PYW=%~dp0.venv\Scripts\pythonw.exe"
set "APP=%~dp0server.py"

schtasks /create /tn "LanMacroPad" /tr "\"%PYW%\" \"%APP%\"" /sc onlogon /rl limited /f
if errorlevel 1 (
  echo [错误] 创建计划任务失败。
  pause
  exit /b 1
)

netsh advfirewall firewall delete rule name="LanMacroPad" >nul 2>&1
netsh advfirewall firewall add rule name="LanMacroPad" dir=in action=allow protocol=TCP localport=8765 >nul 2>&1
if errorlevel 1 (
  echo [提示] 防火墙规则添加失败，可手动放行 TCP 8765。
) else (
  echo 已放行防火墙入站 TCP 8765。
)

echo.
echo 已设置登录时自动启动。
echo 取消自启：schtasks /delete /tn "LanMacroPad" /f
echo 若改过端口，请把本脚本里的 8765 一起改掉。
pause
endlocal
