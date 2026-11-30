@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" exit /b 1
echo Testing one synthetic question and two verifier calls with Google Gemini.
echo These calls use your API quota. No private PDF or account data is sent.
".venv\Scripts\python.exe" -m deployment.check_gemini
set "result=%errorlevel%"
if /i not "%~1"=="--no-pause" pause
exit /b %result%
