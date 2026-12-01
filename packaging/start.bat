@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title 局域网宏键盘

set "PORT=8765"
if exist "data\config.json" call :readport

rem 已经在跑就直接打开网页
netstat -ano | findstr /C:":%PORT%" | findstr /C:"LISTENING" >nul 2>&1
if not errorlevel 1 (
  echo 服务已经在运行：http://127.0.0.1:%PORT%/admin
  if not defined LAMP_NO_BROWSER start "" "http://127.0.0.1:%PORT%/admin"
  ping.exe -n 3 127.0.0.1 >nul
  exit /b 0
)

rem .venv 存在但跑不起来（例如整个文件夹从别的电脑拷过来），先清掉再重建
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -c "import sys" >nul 2>&1
  if errorlevel 1 (
    echo 现有运行环境不可用，正在重建...
    rd /s /q ".venv"
  )
)

rem 解释器优先级：%LAMP_PYTHON% > 项目 .venv > py -3 > python > python3（取系统 PATH）
set "PY="
if defined LAMP_PYTHON if exist "%LAMP_PYTHON%" set "PY=%LAMP_PYTHON%"
if not defined PY if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
if not defined PY call :probe py -3
if not defined PY call :probe python
if not defined PY call :probe python3
if not defined PY (
  echo.
  echo [错误] 没有找到 Python。
  echo 请先安装 Python 3.11 或更高版本：https://www.python.org/downloads/
  echo 安装时务必勾选 "Add python.exe to PATH"，装好后再双击本文件。
  echo 也可以用环境变量 LAMP_PYTHON 指向自己的 python.exe。
  echo.
  pause
  exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
  echo 首次运行：用 "%PY%" 创建独立环境...
  "%PY%" -m venv .venv
  if errorlevel 1 (
    echo [错误] 创建运行环境失败。
    pause
    exit /b 1
  )
)

rem 依赖检查：缺包才装。默认联网装；若包里放了 wheels 目录则优先走离线
".venv\Scripts\python.exe" -c "import fastapi, uvicorn, psutil, pycaw, win32api, qrcode, PIL" >nul 2>&1
if errorlevel 1 (
  call :install
  if errorlevel 1 (
    echo.
    echo [错误] 依赖安装失败。
    echo 详细日志：%TEMP%\lamp-install.log
    echo 首次运行需要联网从 PyPI 下载依赖（约 19MB，1-3 分钟）。
    echo 如果这台电脑完全不能上网，可以把 wheels 文件夹放到本程序目录下再试。
    pause
    exit /b 1
  )
)

echo 正在启动服务...
start "LanMacroPad" ".venv\Scripts\pythonw.exe" "%~dp0server.py"

set /a TRIES=0
:wait
ping.exe -n 2 127.0.0.1 >nul
curl.exe -s -o nul "http://127.0.0.1:%PORT%/login" >nul 2>&1 && goto ready
set /a TRIES+=1
if %TRIES% lss 20 goto wait
echo.
echo [提示] 服务可能还在启动，稍等几秒后手动打开：http://127.0.0.1:%PORT%/admin
if not defined LAMP_NO_BROWSER start "" "http://127.0.0.1:%PORT%/admin"
pause
exit /b 0

:ready
echo.
echo 已启动：http://127.0.0.1:%PORT%/admin
echo 手机连同一个 WiFi，扫页面上的二维码打开。
echo 关闭服务：双击「停止.bat」。
if not defined LAMP_NO_BROWSER start "" "http://127.0.0.1:%PORT%/admin"
ping.exe -n 4 127.0.0.1 >nul
exit /b 0

:install
set "PIPLOG=%TEMP%\lamp-install.log"
if exist "wheels" (
  echo 正在安装依赖：使用本目录下的 wheels 离线包，不需要联网...
  ".venv\Scripts\python.exe" -m pip install --disable-pip-version-check --no-warn-script-location --no-index --find-links wheels -r requirements.txt > "%PIPLOG%" 2>&1
  if not errorlevel 1 exit /b 0
  echo [提示] 离线依赖没装上（多半是 Python 版本不匹配），改为联网安装...
)
echo 正在联网安装依赖，大约 1-3 分钟，需要能访问 PyPI...
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check --no-warn-script-location -r requirements.txt > "%PIPLOG%" 2>&1
exit /b %errorlevel%

:probe
rem 用 PATH 上的候选自报真实路径；没装的静默跳过，Store 占位符也不要
for /f "delims=" %%I in ('%* -c "import sys;print(sys.executable)" 2^>nul') do call :accept "%%I"
exit /b 0

:accept
if defined PY exit /b 0
echo %~1 | findstr /I "WindowsApps" >nul && exit /b 0
set "PY=%~1"
exit /b 0

:readport
for /f "delims=" %%P in ('powershell -NoProfile -Command "try{(Get-Content -Raw 'data\config.json' | ConvertFrom-Json).port}catch{8765}"') do set "PORT=%%P"
exit /b 0
