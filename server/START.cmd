@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul || (
 echo Install Node.js LTS first
 pause
 exit /b 1
)
node.exe -e "require('ws');require('@roamhq/wrtc')" >nul 2>nul
if errorlevel 1 (
 call npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund
 if errorlevel 1 goto failed
)
node.exe server.cjs
if not errorlevel 1 exit /b 0
:failed
echo Check whether another server is already running on port 8787.
pause
