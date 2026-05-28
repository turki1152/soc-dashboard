@echo off
title SOC Dashboard
color 0A

echo.
echo  =============================================
echo    SOC Dashboard — Personal System Monitor
echo  =============================================
echo.

:: Check Python
where python >nul 2>nul
if %errorlevel% neq 0 (
    echo  [ERROR] Python not found in PATH.
    echo  Please install Python 3.8+ from https://python.org
    echo.
    pause
    exit /b 1
)

:: Move to script directory
cd /d "%~dp0"

:: Install / verify dependencies
echo  Installing dependencies...
pip install -r requirements.txt -q --disable-pip-version-check
if %errorlevel% neq 0 (
    echo  [ERROR] Failed to install dependencies.
    pause
    exit /b 1
)

echo.
echo  Starting dashboard...
echo  Open http://localhost:5000 in your browser.
echo  Press Ctrl+C to stop.
echo.

python app.py

echo.
echo  Dashboard stopped.
pause
