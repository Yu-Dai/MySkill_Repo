@echo off
rem Double-click to record the screen. The video is saved as demo-raw.mp4 in the skill folder.
rem When started by "demo.js record", the output path comes from DEMO_VIDEO_OUT.
cd /d "%~dp0.."
if defined DEMO_VIDEO_OUT (
  node scripts\demo.js record --foreground
) else (
  node scripts\demo.js record --out=demo-raw.mp4 --foreground
)
if errorlevel 1 pause
