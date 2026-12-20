@echo off
chcp 65001 >nul
title Home KTV
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js not found. Please install the LTS version from https://nodejs.org
  echo.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Installing packages for the first time...
  call npm install
  if errorlevel 1 ( pause & exit /b 1 )
)

node server.js --open
pause
