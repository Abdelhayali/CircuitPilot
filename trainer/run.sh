#!/usr/bin/env sh
# CircuitPilot Trainer (Linux / macOS): needs Python 3.10+ (python3, with tkinter for the file dialogs:
# sudo apt install python3-tk python3-venv). The training packages are installed from the app (Setup page).
cd "$(dirname "$0")" || exit 1
exec python3 server.py "$@"
