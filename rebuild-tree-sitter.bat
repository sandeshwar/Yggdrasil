@echo off
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvarsall.bat" x64
cd /d "C:\Users\ErnestHome\DEVPROJECTS\Yggdrasil"
echo Rebuilding tree-sitter...
call npm rebuild tree-sitter
echo Done!
