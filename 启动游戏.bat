@echo off
chcp 65001 >nul
title Macau GP - 本地服务器

cd /d "%~dp0"

echo ============================================
echo   Macau GP - 澳门东望洋 GT3
echo ============================================
echo.
echo 正在启动本地服务器，请稍候...
echo.

REM 检查 8010 端口是否已被占用（避免重复启动）
netstat -ano | findstr ":8010" | findstr "LISTENING" >nul
if %errorlevel%==0 (
  echo 服务器已在运行！
  goto OPEN
)

start "MacauGP-Server" /min python -m http.server 8010 --bind 127.0.0.1 --directory "%~dp0"

:WAIT
timeout /t 1 /nobreak >nul
netstat -ano | findstr ":8010" | findstr "LISTENING" >nul
if %errorlevel%==1 goto WAIT

:OPEN
echo 服务器已就绪，正在打开浏览器...
start "" "http://127.0.0.1:8010/index.html"
echo.
echo 游戏地址: http://127.0.0.1:8010
echo 关闭此窗口不会停止服务器。
echo 如需停止服务器，请在任务管理器结束 python.exe 进程。
echo.
timeout /t 5 >nul
