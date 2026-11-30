@echo off
setlocal
cd /d "%~dp0"
echo Stop Start-Project.cmd before saving. Paste your key at the hidden prompt.
".venv\Scripts\python.exe" -m deployment.configure_gemini --groq
set "result=%errorlevel%"
pause
exit /b %result%
