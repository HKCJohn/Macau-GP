@echo off
REM 启动联机服务器，并挂一个公网地址（Cloudflare 隧道）。
REM 需要 Node 18+；首次运行会自动下载 cloudflared。
REM 窗口里会打印一个 https://xxx.trycloudflare.com 链接，把它发给朋友即可。
REM 关掉这个窗口 = 服务器下线。

cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [x] 没有找到 node，请先安装 Node.js 18 或更高版本。
  pause
  exit /b 1
)
if not exist tools\cloudflared.exe (
  echo 首次运行，正在下载 cloudflared...
  mkdir tools 2>nul
  curl -L -o tools\cloudflared.exe "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
)
if not exist tools\cloudflared.exe (
  echo [x] cloudflared 下载失败，请手动下载后放到 tools 目录。
  pause
  exit /b 1
)
if "%GAME_ROOT%"=="" set GAME_ROOT=%~dp0..
echo 游戏文件目录: %GAME_ROOT%
echo.
node tunnel.js
pause
