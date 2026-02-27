@echo off
echo Checking for Visual Studio installations...
"C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe" -products *
echo.
echo Checking if vcvarsall.bat exists for VS 2026...
if exist "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvarsall.bat" (
    echo Found: VS 2026 vcvarsall.bat
) else (
    echo NOT FOUND: VS 2026 vcvarsall.bat
)
echo.
pause
