@echo off
rem Pi coding agent launcher for Paseo. Runs on the Paseo-pinned Node 24 runtime so the
rem system global Node stays untouched; Pi requires Node >= 22.19.0.
setlocal
if not defined RUNTIME_DIR set "RUNTIME_DIR=%USERPROFILE%\.paseo\runtime"
set "NODE24_DIR=%RUNTIME_DIR%\node24"
set "NODE_EXE=%NODE24_DIR%\node.exe"
if not exist "%NODE_EXE%" (
  echo [run-pi] Node 24 runtime not found: "%NODE_EXE%" 1>&2
  echo [run-pi] Point RUNTIME_DIR at the Paseo runtime root ^(default %USERPROFILE%\.paseo\runtime^) or install the node24 runtime. 1>&2
  exit /b 1
)
set "PATH=%NODE24_DIR%;%PATH%"
set "PI_CLI=%~dp0node_modules\@earendil-works\pi-coding-agent\dist\bundle\cli.js"
if not exist "%PI_CLI%" (
  echo [run-pi] Pi CLI bundle missing: "%PI_CLI%" 1>&2
  echo [run-pi] Run npm install for @earendil-works/pi-coding-agent in "%~dp0" first. 1>&2
  exit /b 1
)
"%NODE_EXE%" "%PI_CLI%" %*
exit /b %ERRORLEVEL%
