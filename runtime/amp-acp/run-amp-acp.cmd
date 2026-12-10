@echo off
rem amp-acp launcher for Paseo: resolves the Amp CLI binary, exports AMP_CLI_PATH and starts
rem the ACP bridge over stdio on the Paseo-pinned Node 24 runtime.
rem AMP_CLI_PATH lookup order: existing AMP_CLI_PATH -> %USERPROFILE%\.amp\bin\amp.exe ->
rem local @sourcegraph/amp bundle -> amp.exe on PATH.
setlocal enabledelayedexpansion
if not defined RUNTIME_DIR set "RUNTIME_DIR=%USERPROFILE%\.paseo\runtime"
set "NODE24_DIR=%RUNTIME_DIR%\node24"
set "NODE_EXE=%NODE24_DIR%\node.exe"
if not exist "%NODE_EXE%" (
  echo [run-amp-acp] Node 24 runtime not found: "%NODE_EXE%" 1>&2
  exit /b 1
)
set "PATH=%NODE24_DIR%;%PATH%"

if defined AMP_CLI_PATH if exist "%AMP_CLI_PATH%" goto :ampresolved
if exist "%USERPROFILE%\.amp\bin\amp.exe" (
  set "AMP_CLI_PATH=%USERPROFILE%\.amp\bin\amp.exe"
  goto :ampresolved
)
if exist "%~dp0node_modules\@sourcegraph\amp\node_modules\@ampcode\cli\bin\amp.exe" (
  set "AMP_CLI_PATH=%~dp0node_modules\@sourcegraph\amp\node_modules\@ampcode\cli\bin\amp.exe"
  goto :ampresolved
)
for %%I in (amp.exe) do if exist "%%~$PATH:I" (
  set "AMP_CLI_PATH=%%~$PATH:I"
  goto :ampresolved
)
echo [run-amp-acp] Amp CLI (amp.exe) not found. 1>&2
echo [run-amp-acp] Install it with: powershell -c "irm https://ampcode.com/install.ps1 ^| iex" 1>&2
echo [run-amp-acp] or npm install @sourcegraph/amp in this directory, or set AMP_CLI_PATH. 1>&2
exit /b 1

:ampresolved
set "ACP_ENTRY=%~dp0node_modules\amp-acp\dist\index.js"
if not exist "%ACP_ENTRY%" (
  echo [run-amp-acp] amp-acp entry missing: "%ACP_ENTRY%" 1>&2
  exit /b 1
)
echo [run-amp-acp] AMP_CLI_PATH=!AMP_CLI_PATH! 1>&2
"%NODE_EXE%" "%ACP_ENTRY%" %*
exit /b %ERRORLEVEL%
