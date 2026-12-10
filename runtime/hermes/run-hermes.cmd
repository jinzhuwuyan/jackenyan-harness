@echo off
setlocal EnableExtensions

rem Paseo runtime wrapper for the native Windows Hermes Agent install.
rem Resolves hermes locally, then runs it in ACP (Agent Client Protocol) mode.
rem
rem Hermes speaks JSON-RPC on stdout in ACP mode, so this wrapper writes nothing
rem to stdout except the Hermes process itself; all diagnostics go to stderr.
rem Delayed expansion is deliberately left off so '!' inside ACP arguments is
rem passed through untouched.
rem
rem Set HERMES_EXE to pin a specific build and bypass resolution entirely.

set "HERMES_BIN=%HERMES_EXE%"

rem v1.0.0 publishes the launcher into <hermes-home>\bin alongside hermes-acp.exe.
if not defined HERMES_BIN if defined LOCALAPPDATA if exist "%LOCALAPPDATA%\hermes\bin\hermes.exe" set "HERMES_BIN=%LOCALAPPDATA%\hermes\bin\hermes.exe"
rem Older layouts shipped the entry point inside the checkout's venv.
if not defined HERMES_BIN if defined LOCALAPPDATA if exist "%LOCALAPPDATA%\hermes\hermes-agent\.venv\Scripts\hermes.exe" set "HERMES_BIN=%LOCALAPPDATA%\hermes\hermes-agent\.venv\Scripts\hermes.exe"
if not defined HERMES_BIN if defined LOCALAPPDATA if exist "%LOCALAPPDATA%\hermes\hermes-agent\venv\Scripts\hermes.exe" set "HERMES_BIN=%LOCALAPPDATA%\hermes\hermes-agent\venv\Scripts\hermes.exe"
if not defined HERMES_BIN if defined USERPROFILE if exist "%USERPROFILE%\.local\bin\hermes.exe" set "HERMES_BIN=%USERPROFILE%\.local\bin\hermes.exe"
rem Last resort: whatever "hermes" the current PATH resolves to.
if not defined HERMES_BIN (
    where hermes >nul 2>&1
    if not errorlevel 1 set "HERMES_BIN=hermes"
)

if not defined HERMES_BIN (
    echo run-hermes.cmd: Hermes Agent not found. Install it with https://hermesagent.com/install.ps1, or set HERMES_EXE to the full path of hermes.exe. 1>&2
    exit /b 1
)

call "%HERMES_BIN%" acp %*
endlocal & exit /b %ERRORLEVEL%
