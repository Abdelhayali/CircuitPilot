@echo off
rem CircuitPilot Trainer (Windows): needs Python 3.10+ (python.org or the Microsoft Store). The training packages are
rem installed from the app (Setup page).
cd /d "%~dp0"
where py >nul 2>nul && (start "" /b pyw -3 server.py %* || py -3 server.py %*) && goto :eof
where pythonw >nul 2>nul && (start "" /b pythonw server.py %*) && goto :eof
python server.py %*
if errorlevel 1 (echo Python 3.10 or newer is needed: https://www.python.org/downloads/ & pause)
