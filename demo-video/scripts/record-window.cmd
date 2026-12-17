@echo off
rem Double-click to record only the window that is in front when the countdown ends.
cd /d "%~dp0.."
node scripts\demo.js record --out=demo-raw.mp4 --window --foreground
if errorlevel 1 pause
