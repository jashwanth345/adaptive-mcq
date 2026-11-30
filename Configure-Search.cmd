@echo off
setlocal
cd /d "%~dp0"
".venv\Scripts\python.exe" -m deployment.configure_serper
pause
