@echo off
setlocal
rem MiniMax Code requires Node >=22.19 / 24.x; system default is Node 20.
rem Prepend the dedicated Node 24 runtime so any child "node" process resolves to it.
set "PATH=%USERPROFILE%\.paseo\runtime\node24;%PATH%"
"%USERPROFILE%\.paseo\runtime\node24\node.exe" "%USERPROFILE%\.paseo\runtime\minimax-code\node_modules\@minimax-ai\code\cli.js" acp
