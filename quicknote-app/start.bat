@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
start "" /b cmd /c "npx electron ."
