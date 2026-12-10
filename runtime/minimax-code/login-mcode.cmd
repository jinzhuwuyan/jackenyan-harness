@echo off
setlocal
rem Run "mcode login" (interactive MiniMax account sign-in).
rem Pass extra args, e.g. login-mcode.cmd --region cn  or  --no-browser
set "RUNTIME_DIR=%~dp0.."
set "NODE_EXE=node"
if exist "%RUNTIME_DIR%\node24\node.exe" (
  set "PATH=%RUNTIME_DIR%\node24;%PATH%"
  set "NODE_EXE=%RUNTIME_DIR%\node24\node.exe"
)
"%NODE_EXE%" "%~dp0node_modules\@minimax-ai\code\cli.js" login %*
