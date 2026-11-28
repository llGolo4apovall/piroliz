@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo Установка зависимостей...
python -m pip install -r requirements.txt

echo.
echo Запуск сервера. Откройте в браузере: http://localhost:8000
echo Для доступа с других компьютеров: http://ВАШ-IP:8000
echo Остановка: Ctrl+C
echo.

python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
pause
