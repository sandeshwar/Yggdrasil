@echo off
setlocal EnableDelayedExpansion

REM Initialize Visual Studio 2026 environment
echo Initializing Visual Studio 2026 environment...
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvarsall.bat" x64

echo.
echo Environment initialized. Installing tree-sitter packages...
echo.

REM Change to project directory
cd /d "C:\Users\ErnestHome\DEVPROJECTS\Yggdrasil"

REM Set npm config to use C++20
set "npm_config_clang=1"
set "npm_config_msvs_version=2022"

REM Install packages with Python explicitly set
call npm install --save-dev tree-sitter tree-sitter-go --build-from-source

echo.
echo Installation complete!
endlocal
