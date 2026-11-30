@echo off
setlocal
cd /d "%~dp0"
echo Stop the project with Ctrl+C in its startup window before configuring email.
echo The Email recovery setup window will ask for Gmail and a Gmail App Password.
echo Do not enter your normal Google password. Do not share the App Password in chat.
".venv\Scripts\python.exe" -m deployment.configure_mail
pause
