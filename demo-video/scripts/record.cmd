@echo off
rem Double-click to record the screen. The video is saved as demo-raw.mp4 in the skill folder.
cd /d "%~dp0.."
node scripts\demo.js record --out=demo-raw.mp4 --foreground
if errorlevel 1 pause
