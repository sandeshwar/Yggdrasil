@echo off
setlocal EnableDelayedExpansion

REM Initialize Visual Studio 2026 environment
echo Initializing Visual Studio 2026 environment...
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvarsall.bat" x64

REM Force C++20 standard
set "CXXFLAGS=/std:c++20 /EHsc"
set "CCFLAGS=/std:c20"
set "npm_config_target_platform=64"

echo.
echo Installing tree-sitter with C++20...
echo.

cd /d "C:\Users\ErnestHome\DEVPROJECTS\Yggdrasil"

call npm install --save-dev tree-sitter tree-sitter-go

endlocal
