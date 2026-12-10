@echo off
setlocal
rem Qwen Code requires Node >= 22; the system default is Node 20.
rem Prepend the dedicated Node 24 runtime so any child "node" process resolves to it.
set "PATH=%USERPROFILE%\.paseo\runtime\node24;%PATH%"

rem The Token Plan key lives in the user-level environment (QWEN_API_KEY).
rem Resolve it here at spawn time so the secret never has to be written into
rem Paseo's config.json. An already-exported OPENAI_API_KEY always wins.
if not defined OPENAI_API_KEY (
  for /f "tokens=2,*" %%a in ('reg query HKCU\Environment /v QWEN_API_KEY 2^>nul') do set "OPENAI_API_KEY=%%b"
)
if not defined OPENAI_API_KEY (
  echo Qwen Code: QWEN_API_KEY is not set in the user environment. 1>&2
  exit /b 1
)

rem Alibaba ModelStudio Token Plan (China / Beijing). Override with
rem QWEN_TOKEN_PLAN_BASE_URL to switch region, e.g. the Singapore endpoint
rem https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1
if not defined QWEN_TOKEN_PLAN_BASE_URL set "QWEN_TOKEN_PLAN_BASE_URL=https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"

rem Default model; override with QWEN_CODE_MODEL.
if not defined QWEN_CODE_MODEL set "QWEN_CODE_MODEL=qwen3.7-plus"

"%USERPROFILE%\.paseo\runtime\node24\node.exe" "%USERPROFILE%\.paseo\runtime\qwen-code\node_modules\@qwen-code\qwen-code\cli-entry.js" --acp --auth-type openai --openai-base-url "%QWEN_TOKEN_PLAN_BASE_URL%" --model "%QWEN_CODE_MODEL%" %*
