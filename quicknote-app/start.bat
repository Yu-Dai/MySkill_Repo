@echo off
rem ============================================================
rem  QuickNote launcher - double-click this file.
rem    1. find Python 3.11+
rem    2. create .venv  (rebuilt automatically if it is broken)
rem    3. install packages from requirements.txt
rem    4. start QuickNote
rem  "start.bat debug" keeps this window open and shows errors.
rem  ASCII-only on purpose: cmd.exe reads batch files in the
rem  system code page, so Chinese text here would break.
rem ============================================================
setlocal
title QuickNote
cd /d "%~dp0"

set "VENV_PY=.venv\Scripts\python.exe"
set "VENV_PYW=.venv\Scripts\pythonw.exe"
set "TRUST=--trusted-host pypi.org --trusted-host files.pythonhosted.org --trusted-host pypi.python.org"
set "CHECK=import webview, pystray, PIL"

rem ---- 1. Is the existing .venv usable? An interrupted first run leaves a broken one.
if not exist "%VENV_PY%" goto :make_venv
"%VENV_PY%" -c "import sys, pip; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>nul
if not errorlevel 1 goto :check_packages
echo [QuickNote] The existing .venv is broken or too old. Rebuilding it ...
rmdir /s /q ".venv"
if exist ".venv" goto :venv_locked

:make_venv
rem ---- 2. Find Python 3.11 or newer.
set "PY="
py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>nul
if not errorlevel 1 set "PY=py -3"
if defined PY goto :create_venv
python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>nul
if not errorlevel 1 set "PY=python"
if not defined PY goto :no_python

:create_venv
echo [QuickNote] Step 1/3  Creating Python environment in .venv  - about 20 seconds, please wait ...
%PY% -m venv .venv
if errorlevel 1 goto :venv_failed
if not exist "%VENV_PY%" goto :venv_failed

:check_packages
rem ---- 3. Install packages only when something is missing.
"%VENV_PY%" -c "%CHECK%" >nul 2>nul
if not errorlevel 1 goto :run

echo [QuickNote] Step 2/3  Installing packages  - needs network, about 1 minute ...
"%VENV_PY%" -m pip install --disable-pip-version-check -r requirements.txt %TRUST%
if not errorlevel 1 goto :verify

rem The company network may need a proxy. pip reads HTTPS_PROXY by itself; try once more if it is set.
if not defined HTTPS_PROXY goto :pip_failed
echo [QuickNote] Retrying through the proxy in HTTPS_PROXY ...
"%VENV_PY%" -m pip install --disable-pip-version-check -r requirements.txt %TRUST% --proxy "%HTTPS_PROXY%"
if errorlevel 1 goto :pip_failed

:verify
"%VENV_PY%" -c "%CHECK%"
if errorlevel 1 goto :import_failed

:run
rem ---- 4. Start.
if /i "%~1"=="debug" goto :run_debug
echo [QuickNote] Step 3/3  Starting QuickNote ...
start "" "%VENV_PYW%" "%~dp0run_quicknote.pyw" %*
exit /b 0

:run_debug
echo [QuickNote] Debug mode: QuickNote runs in this window. Close the window to quit.
"%VENV_PY%" -m quicknote
echo.
echo [QuickNote] QuickNote ended with exit code %ERRORLEVEL%.
echo             Log file: %LOCALAPPDATA%\QuickNote\quicknote.log
goto :end

:no_python
echo.
echo [ERROR] Python 3.11 or newer was not found.
echo         Install Python from python.org and tick "Add python.exe to PATH",
echo         then run start.bat again.
goto :end

:venv_locked
echo.
echo [ERROR] Could not delete the old .venv folder.
echo         Quit QuickNote from the tray icon, close other windows that use this
echo         folder, delete the .venv folder by hand, then run start.bat again.
goto :end

:venv_failed
echo.
echo [ERROR] Could not create the Python environment in .venv.
echo         Scroll up to read the message from Python.
if exist ".venv" rmdir /s /q ".venv"
goto :end

:pip_failed
echo.
echo [ERROR] Package install failed. Scroll up to read the message from pip.
echo.
echo   SSL / certificate error, or cannot connect:
echo     the company network needs a proxy. Run this in this folder, with your proxy:
echo       %VENV_PY% -m pip install -r requirements.txt %TRUST% --proxy http://PROXY_HOST:PORT
echo.
echo   The company has an internal package index:
echo       %VENV_PY% -m pip install -r requirements.txt -i INDEX_URL --trusted-host INDEX_HOST
echo.
echo   Then run start.bat again. It continues from where it stopped.
goto :end

:import_failed
echo.
echo [ERROR] Packages were installed but cannot be loaded. The message is above.
echo         Delete the .venv folder and run start.bat again.
goto :end

:end
echo.
echo Press any key to close this window.
pause >nul
endlocal
exit /b 1
