@echo off
rem OpenCode v2 CLI launcher for Paseo. Directory is deliberately "opencode-cli": the
rem sibling "opencode" folder belongs to Paseo's internal ACP runtime and must not be reused.
setlocal
if not defined RUNTIME_DIR set "RUNTIME_DIR=%USERPROFILE%\.paseo\runtime"
set "NODE24_DIR=%RUNTIME_DIR%\node24"
set "PATH=%NODE24_DIR%;%PATH%"
set "OC_EXE=%~dp0node_modules\@opencode\cli\bin\opencode.exe"
if exist "%OC_EXE%" goto :runexe
set "OC_CMD=%~dp0node_modules\.bin\opencode.cmd"
if exist "%OC_CMD%" goto :runcmd
echo [run-opencode] @opencode/cli is not installed under "%~dp0node_modules" 1>&2
echo [run-opencode] Run npm install in this directory without --ignore-scripts ^(postinstall picks the Windows binary^). 1>&2
exit /b 1
:runexe
"%OC_EXE%" %*
exit /b %ERRORLEVEL%
:runcmd
call "%OC_CMD%" %*
exit /b %ERRORLEVEL%
