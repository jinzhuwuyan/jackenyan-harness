@echo off
setlocal
rem Run "mcode login" (interactive MiniMax account sign-in) under Node 24.
rem Pass extra args, e.g. login-mcode.cmd --region cn  or  --no-browser
set "PATH=%USERPROFILE%\.paseo\runtime\node24;%PATH%"
"%USERPROFILE%\.paseo\runtime\node24\node.exe" "%USERPROFILE%\.paseo\runtime\minimax-code\node_modules\@minimax-ai\code\cli.js" login %*
