@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Use the configured installation at "%USERPROFILE%\adaptive-mcq".
  pause
  exit /b 1
)
echo Stop the project with Ctrl+C in its startup window before configuring Gemini.
echo A window titled "Adaptive MCQ - Gemini API key" will open.
echo Copy the key from Google AI Studio, click its masked field, press Ctrl+V, and click Save key.
".venv\Scripts\python.exe" -m deployment.configure_gemini --gui
set "result=%errorlevel%"
pause
exit /b %result%
