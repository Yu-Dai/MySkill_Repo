@echo off
rem QuickNote build - double-click this file. Output: dist\QuickNote (a folder)
rem   build.bat onefile   builds a single file instead: dist\QuickNote.exe
rem ASCII-only on purpose: cmd.exe reads batch files in the system code page.
setlocal
title QuickNote build
cd /d "%~dp0.."
set "QUICKNOTE_ONEFILE="
if /i "%~1"=="onefile" set "QUICKNOTE_ONEFILE=1"

if not exist ".venv\Scripts\python.exe" (
  echo [ERROR] .venv was not found. Run start.bat once first ^(see README, Install^).
  goto :end
)

".venv\Scripts\python.exe" -c "import PyInstaller" >nul 2>nul
if errorlevel 1 (
  echo [QuickNote] Installing PyInstaller ...
  ".venv\Scripts\python.exe" -m pip install --disable-pip-version-check "pyinstaller>=6.10" --trusted-host pypi.org --trusted-host files.pythonhosted.org --trusted-host pypi.python.org
  if errorlevel 1 (
    echo [ERROR] Could not install PyInstaller. See README ^(Install^) for proxy options.
    goto :end
  )
)

".venv\Scripts\python.exe" -m PyInstaller --noconfirm --clean --distpath dist --workpath build packaging\quicknote.spec
echo.
if errorlevel 1 (
  echo  BUILD FAILED. Scroll up to read the message.
) else (
  if defined QUICKNOTE_ONEFILE (
    echo  BUILD FINISHED. Output file: dist\QuickNote.exe
  ) else (
    echo  BUILD FINISHED. Output folder: dist\QuickNote  ^(give the whole folder to others^)
  )
)

:end
echo.
echo Press any key to close this window.
pause >nul
endlocal
