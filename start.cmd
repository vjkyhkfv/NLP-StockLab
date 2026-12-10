@echo off
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 goto missing
echo StockLab market history. Node.js 22+ required.
node server.mjs
pause
exit /b
:missing
echo Node.js 22+ is required. Install from https://nodejs.org/
pause
