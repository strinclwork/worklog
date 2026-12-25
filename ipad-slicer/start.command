#!/bin/bash
# Spuštění na Macu: poklepat ve Finderu.
cd "$(dirname "$0")" || exit 1
konec() { echo; echo "$1"; read -r -p "Enter zavře okno. "; exit 1; }
if [ ! -x .venv/bin/python ] || [ ! -f .venv/hotovo.txt ]; then
  echo "První spuštění, připravuji prostředí..."
  PY=""
  for p in /Library/Frameworks/Python.framework/Versions/3.*/bin/python3 /usr/local/bin/python3 /opt/homebrew/bin/python3 $(command -v python3); do
    if [ "$p" = /usr/bin/python3 ] && ! xcode-select -p >/dev/null 2>&1; then continue; fi
    if [ -x "$p" ] && "$p" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then PY="$p"; break; fi
  done
  [ -n "$PY" ] || konec "Chybí Python 3.10 nebo novější. Nainstaluj ho z python.org a spusť mě znovu."
  "$PY" -m venv --clear .venv || konec "Prostředí se nepodařilo vytvořit."
  .venv/bin/python -m pip install -r requirements.txt || konec "Instalace se nepovedla, zkontroluj internet."
  echo ok > .venv/hotovo.txt
fi
# Dokud okno běží, Mac sám neusne. Zavřené víko ho ale uspí.
if command -v caffeinate >/dev/null; then caffeinate -i .venv/bin/python server.py; else .venv/bin/python server.py; fi
konec "Slicer skončil."
