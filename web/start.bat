@echo off
title Mail Cases Web Server

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js 22.5+ ^(recommended 24 LTS^).
  echo Download: https://nodejs.org/
  pause
  exit /b 1
)

echo Node.js version:
node -v
echo.
echo Starting Mail Cases Web Server...
echo Keep this window open while using http://localhost:3860
echo.

node "%~dp0server.js"
echo.
echo [STOPPED] Server exited with code %ERRORLEVEL%.
echo If you see an error above, please copy and share it.
pause
