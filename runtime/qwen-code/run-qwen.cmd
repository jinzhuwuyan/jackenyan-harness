@echo off
setlocal
set "RUNTIME_DIR=%~dp0.."
set "NODE_EXE=node"
if exist "%RUNTIME_DIR%\node24\node.exe" (
  set "PATH=%RUNTIME_DIR%\node24;%PATH%"
  set "NODE_EXE=%RUNTIME_DIR%\node24\node.exe"
)

rem Resolve QWEN_API_KEY from user environment at spawn time so no secret is stored in config.json.
if not defined OPENAI_API_KEY (
  if defined QWEN_API_KEY (
    set "OPENAI_API_KEY=%QWEN_API_KEY%"
  ) else (
    for /f "tokens=2,*" %%a in ('reg query HKCU\Environment /v QWEN_API_KEY 2^>nul') do set "OPENAI_API_KEY=%%b"
  )
)
if not defined OPENAI_API_KEY (
  echo Qwen Code: QWEN_API_KEY is not set in the user environment. 1>&2
  exit /b 1
)

if not defined QWEN_TOKEN_PLAN_BASE_URL set "QWEN_TOKEN_PLAN_BASE_URL=https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
if not defined QWEN_CODE_MODEL set "QWEN_CODE_MODEL=qwen3.8-flash"

"%NODE_EXE%" "%~dp0node_modules\@qwen-code\qwen-code\cli-entry.js" --acp --auth-type openai --openai-base-url "%QWEN_TOKEN_PLAN_BASE_URL%" --model "%QWEN_CODE_MODEL%" %*
