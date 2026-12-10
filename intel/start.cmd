@echo off
setlocal
cd /d "%~dp0.."
if not exist ".venv\Scripts\python.exe" (
  echo Set up .venv using the commands in intel\README.md before running this file.
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -m uvicorn intel.main:app --host 127.0.0.1 --port 8798
endlocal
