@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (
  echo Prvni spusteni, pripravuji prostredi...
  py -3 -m venv .venv || (echo Chybi Python. Nainstalujte ho z python.org a zkuste to znovu. & pause & exit /b 1)
)
if not exist .venv\hotovo.txt (
  .venv\Scripts\python.exe -m pip install -r requirements.txt || (echo Instalace se nepovedla, zkontrolujte internet. & pause & exit /b 1)
  echo ok> .venv\hotovo.txt
)
.venv\Scripts\python.exe server.py
pause
