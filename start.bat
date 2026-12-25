@echo off
setlocal
title TG Backup Station
cd /d "%~dp0"

set "NODE="
if exist "%~dp0node.exe" set "NODE=%~dp0node.exe"

if not defined NODE (
  for /f "delims=" %%i in ('where node 2^>nul') do (
    if not defined NODE set "NODE=%%i"
  )
)

if not defined NODE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE=%ProgramFiles(x86)%\nodejs\node.exe"

if not defined NODE (
  echo [ERROR] Node.js runtime not found.
  echo         Install LTS from https://nodejs.org then run this file again.
  pause
  exit /b 1
)

set "APP_PORT=%PORT%"
if not defined APP_PORT set "APP_PORT=8787"

echo Using runtime: %NODE%

netstat -ano | findstr /R /C:":%APP_PORT% .*LISTENING" >nul 2>nul
if not errorlevel 1 (
  echo Server is already running. Opening browser...
  start "" "http://127.0.0.1:%APP_PORT%"
  timeout /t 2 >nul
  exit /b 0
)

rem Optional cleanup of leftover tdl processes that may lock session copies.
rem Telegram Desktop (Telegram.exe) is never touched.
rem Set SKIP_TDL_CLEANUP=1 to skip this step.
if not "%SKIP_TDL_CLEANUP%"=="1" taskkill /IM tdl.exe /F >nul 2>nul

echo Starting TG Backup Station ... close this window to stop the service.
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:%APP_PORT%'"
"%NODE%" server.js
echo.
echo Service stopped. Press any key to close.
pause >nul
