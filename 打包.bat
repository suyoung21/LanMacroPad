@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title 打包 局域网宏键盘

rem 生成 dist\LanMacroPad（绿色目录）+ dist\局域网宏键盘_YYYYMMDD.zip
rem 只打程序本身：server.py / app / web / requirements.txt / README.md + 接收方脚本
rem 不打 data（配对码、布局）、.venv、日志、__pycache__、测试产物、开发机启停脚本
rem 依赖由接收方首次启动时联网安装（启动.bat 会 pip install -r requirements.txt）

set "APPNAME=局域网宏键盘"
set "OUT=%~dp0dist"
set "APP=%OUT%\LanMacroPad"

if not exist "server.py" goto :nosource

for /f "delims=" %%D in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd"') do set "STAMP=%%D"
if not defined STAMP set "STAMP=manual"

echo [1/3] 清理旧产物...
if exist "%OUT%" rd /s /q "%OUT%"
mkdir "%APP%" 2>nul
if not exist "%APP%" goto :fail

echo [2/3] 复制程序文件...
robocopy "%~dp0." "%APP%" /E /NFL /NDL /NJH /NJS /NP /XD data .venv __pycache__ dist .playwright-cli packaging /XF "*.pyc" "*.log" "*.out" "*.tmp" "*.yaml" "*.bat" ".gitignore" "tailwind.input.css" >nul
if errorlevel 8 goto :fail

echo [3/3] 放入接收方脚本并压缩...
copy /y "packaging\start.bat" "%APP%\启动.bat" >nul || goto :fail
copy /y "packaging\stop.bat" "%APP%\停止.bat" >nul || goto :fail
copy /y "packaging\autostart.bat" "%APP%\开机自启.bat" >nul || goto :fail
copy /y "packaging\notes.txt" "%APP%\使用说明.txt" >nul || goto :fail

powershell -NoProfile -ExecutionPolicy Bypass -File "packaging\zip.ps1" -Source "%APP%" -Destination "%OUT%\%APPNAME%_%STAMP%.zip"
if errorlevel 1 goto :fail

echo.
echo 打包完成：
echo   绿色目录：%APP%
echo   分发包　：%OUT%\%APPNAME%_%STAMP%.zip
echo.
echo 发给别人时只发 zip；对方解压后双击「启动.bat」。
echo 首次启动需要联网装依赖（约 1-3 分钟），之后启动是秒开。
if defined LAMP_NO_PAUSE exit /b 0
pause
exit /b 0

:nosource
echo [错误] 当前目录没有 server.py，请在项目根目录运行本脚本。
pause
exit /b 1

:fail
echo.
echo [错误] 打包失败，请检查上面的输出。
pause
exit /b 1
