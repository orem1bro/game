@echo off
chcp 65001 >nul
cd /d "%~dp0"
set LOCAL_OFFLINE=1
set HOST=127.0.0.1
set PORT=8000
echo ====================================================
echo   Локальный ОФФЛАЙН-сервер «Драг на районе»
echo   Адрес: http://127.0.0.1:8000
echo   Работает даже БЕЗ интернета (отдельная drag_local_dev.db)
echo   После правок в cars.js просто жми Ctrl+Shift+R в браузере!
echo ====================================================
start /b cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:8000"
".\.venv\Scripts\python.exe" -m backend.main
pause
