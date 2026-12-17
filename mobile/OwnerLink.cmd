@echo off
setlocal
cd /d "%~dp0"
title QuoteDesk - Private owner link
:menu
echo.
echo    QUOTEDESK  /  Private phone access
echo    Keep QuoteDesk and Tailscale running on this PC.
echo    1   Start for up to 8 hours
echo    2   Check connection and closing time (UTC)
echo    3   Stop phone access, leave desktop running
echo    4   Exit menu without changing the connection
echo.
choice /c 1234 /n /m "Choose 1, 2, 3 or 4: "
if errorlevel 4 exit /b 0
if errorlevel 3 goto stop
if errorlevel 2 goto status
if errorlevel 1 goto start
exit /b 0
:start
powershell.exe -NoProfile -NonInteractive -File "%~dp0PrivateLink.ps1" -Mode Run
if errorlevel 1 goto menu
:status
powershell.exe -NoProfile -NonInteractive -File "%~dp0PrivateLink.ps1" -Mode Status
goto menu
:stop
powershell.exe -NoProfile -NonInteractive -File "%~dp0PrivateLink.ps1" -Mode Stop
goto menu
