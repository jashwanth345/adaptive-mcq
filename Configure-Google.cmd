@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Use the installed project: cd /d "%%USERPROFILE%%\adaptive-mcq"
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -m deployment.configure_google
pause
