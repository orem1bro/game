@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Запуск локальной админ-панели БД (http://127.0.0.1:8088)...
echo Закройте это окно, чтобы остановить админку.
.\.venv\Scripts\python admin_panel.py
pause
