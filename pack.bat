@echo off
rem Pack a skill into dist\<skill>.zip for upload.
rem Usage: pack.bat to-markdown    or    pack.bat demo-video to-markdown
rem Double-click (no argument) lists the skills that can be packed.
rem This file is ASCII-only on purpose: cmd.exe reads batch files in the system code page.
setlocal
cd /d "%~dp0"
node tools\pack-skill.js %*
set "RESULT=%ERRORLEVEL%"
if "%~1"=="" pause
if not "%RESULT%"=="0" pause
exit /b %RESULT%
