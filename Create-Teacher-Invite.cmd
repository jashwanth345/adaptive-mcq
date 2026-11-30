@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" goto tryinstalled
if not exist ".env" goto tryinstalled
goto show
:tryinstalled
if /i "%CD%"=="%USERPROFILE%\adaptive-mcq" goto failed
if not exist "%USERPROFILE%\adaptive-mcq\Create-Teacher-Invite.cmd" goto failed
call "%USERPROFILE%\adaptive-mcq\Create-Teacher-Invite.cmd"
exit /b %errorlevel%
:show
".venv\Scripts\python.exe" -m deployment.teacher_invites
pause
exit /b 0
:failed
echo Teacher signup needs no invitation. Open the app signup page and select Teacher.
pause
exit /b 1
