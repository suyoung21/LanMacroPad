@echo off
setlocal EnableExtensions
rem LanMacroPad 启动脚本（开发机 / 本机通用）
rem 不写死任何绝对路径：解释器全部取自环境变量和系统 PATH，整个目录可以直接拷给别人。
rem 解释器优先级：%LAMP_PYTHON% > 本目录 .venv > py -3 > python > python3
cd /d "%~dp0"

set "PY="
if defined LAMP_PYTHON if exist "%LAMP_PYTHON%" set "PY=%LAMP_PYTHON%"
if not defined PY if exist "%~dp0.venv\Scripts\python.exe" set "PY=%~dp0.venv\Scripts\python.exe"
if not defined PY call :probe py -3
if not defined PY call :probe python
if not defined PY call :probe python3
if not defined PY (
  echo.
  echo [错误] 没有找到可用的 Python 解释器。
  echo 请安装 Python 3.11+ ^(https://www.python.org/downloads/^)，安装时勾选 "Add python.exe to PATH"；
  echo 或者设置环境变量 LAMP_PYTHON 指向你的 python.exe。
  echo.
  pause
  exit /b 1
)

if not exist "%~dp0.venv\Scripts\python.exe" (
  echo 首次运行：使用 "%PY%" 创建虚拟环境 .venv ...
  "%PY%" -m venv "%~dp0.venv"
  if errorlevel 1 goto :venvfail
  echo 正在安装依赖（首次需要联网，约 1-3 分钟）...
  "%~dp0.venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r "%~dp0requirements.txt"
  if errorlevel 1 goto :pipfail
)

set "PYW=%~dp0.venv\Scripts\pythonw.exe"
if not exist "%PYW%" set "PYW=%~dp0.venv\Scripts\python.exe"
start "LanMacroPad" "%PYW%" "%~dp0server.py"
exit /b 0

:probe
rem 用 PATH 上的候选解释器问出自己的真实路径；失败（没装）就静默跳过。
for /f "delims=" %%I in ('%* -c "import sys;print(sys.executable)" 2^>nul') do call :accept "%%I"
exit /b 0

:accept
if defined PY exit /b 0
echo %~1 | findstr /I "WindowsApps" >nul && exit /b 0
set "PY=%~1"
exit /b 0

:venvfail
echo [错误] 创建虚拟环境失败。
pause
exit /b 1

:pipfail
echo [错误] 依赖安装失败，请检查网络后重试。
pause
exit /b 1
