@echo off
rem OpenClaw ACP entrypoint for Paseo: `openclaw acp` speaks the Agent Client Protocol over stdio.
setlocal
if not defined RUNTIME_DIR set "RUNTIME_DIR=%USERPROFILE%\.paseo\runtime"
set "NODE24_DIR=%RUNTIME_DIR%\node24"
set "NODE_EXE=%NODE24_DIR%\node.exe"
if not exist "%NODE_EXE%" (
  echo [run-openclaw] Node 24 runtime not found: "%NODE_EXE%" 1>&2
  exit /b 1
)
set "PATH=%NODE24_DIR%;%PATH%"
set "CLAW_ENTRY=%~dp0node_modules\openclaw\openclaw.mjs"
if not exist "%CLAW_ENTRY%" (
  echo [run-openclaw] OpenClaw is not installed under "%~dp0node_modules" 1>&2
  exit /b 1
)
"%NODE_EXE%" "%CLAW_ENTRY%" acp %*
exit /b %ERRORLEVEL%
