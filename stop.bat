@echo off
setlocal
set "PIDFILE=%~dp0data\server.pid"
set "LOGFILE=%~dp0data\server.log"
if not exist "%PIDFILE%" (
  echo LanMacroPad is not running, or the pid file is missing.
  goto :done
)
set /p PID=<"%PIDFILE%"
if not defined PID goto :done

rem Graceful shutdown first, then make sure the log is cleared even on forced kill.
curl.exe -s -m 3 -X POST http://127.0.0.1:8765/api/shutdown >nul 2>&1
ping.exe -n 3 127.0.0.1 >nul 2>&1

if exist "%PIDFILE%" (
  taskkill /PID %PID% /F >nul 2>&1
  ping.exe -n 2 127.0.0.1 >nul 2>&1
)
del "%PIDFILE%" >nul 2>&1
type nul > "%LOGFILE%" 2>nul
echo LanMacroPad stopped; log cleared.
:done
endlocal
