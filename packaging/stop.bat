@echo off
setlocal
cd /d "%~dp0"

set "PORT=8765"
if exist "data\config.json" (
  for /f %%p in ('powershell -NoProfile -Command "try{(Get-Content -Raw 'data\config.json' | ConvertFrom-Json).port}catch{8765}"') do set "PORT=%%p"
)

set "PID="
if exist "data\server.pid" set /p PID=<"data\server.pid"

rem 先请求优雅关闭，再按 pid 兜底。
rem 这里用 curl.exe / ping.exe 带扩展名：机器上装了 Git 之类的工具时，
rem PATH 里的 GNU curl / timeout 会盖掉 Windows 自带的命令，导致脚本报错。
curl.exe -s -o nul -X POST "http://127.0.0.1:%PORT%/api/shutdown" >nul 2>&1
ping.exe -n 3 127.0.0.1 >nul
if defined PID taskkill /PID %PID% /F >nul 2>&1
del "data\server.pid" >nul 2>&1
if exist "data\server.log" type nul > "data\server.log"

echo 服务已停止。
ping.exe -n 3 127.0.0.1 >nul
endlocal
