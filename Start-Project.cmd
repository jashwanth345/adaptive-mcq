@echo off
setlocal
cd /d "%~dp0"
echo Project folder: "%CD%"
if not exist ".venv\Scripts\python.exe" goto missingpython
if not exist ".env" goto missingenv
".venv\Scripts\python.exe" -m deployment.launcher
if errorlevel 1 goto failed
exit /b 0

:missingpython
echo This copy is not configured: .venv\Scripts\python.exe is missing.
echo For the installed copy on this computer, run these in Command Prompt:
echo   cd /d "%USERPROFILE%\adaptive-mcq"
echo   Start-Project.cmd
goto failed

:missingenv
echo This copy has no .env configuration. Follow docs\local-deployment.md to set it up.
goto failed

:failed
echo.
echo Startup did not complete. Read docs\local-development.md for the next step.
echo Application logs: "%CD%\logs"
echo Database log: "%CD%\data\native-postgres\operator.log"
if /i "%~1"=="--no-pause" exit /b 1
pause
exit /b 1
