@echo off
setlocal
cd /d "%~dp0"

rem QuickNote launcher. First run creates .venv and installs packages.
rem If pip cannot reach PyPI on the company network, see README (Install).

set "PY=python"
where py >/dev/null 2>/dev/null && set "PY=py -3"

if not exist ".venv\Scripts\pythonw.exe" (
  echo [QuickNote] Creating Python environment in .venv ...
  %PY% -m venv .venv
  if errorlevel 1 goto :nopython
)

".venv\Scripts\python.exe" -c "import webview, pystray, PIL" >/dev/null 2>nul
if errorlevel 1 (
  echo [QuickNote] Installing packages ...
  ".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r requirements.txt --trusted-host pypi.org --trusted-host files.pythonhosted.org --trusted-host pypi.python.org
  if errorlevel 1 goto :pipfailed
)

start "" ".venv\Scripts\pythonw.exe" "%~dp0run_quicknote.pyw" %*
exit /b 0

:nopython
echo.
echo [QuickNote] Python 3.11 or newer was not found. Install Python, then run start.bat again.
pause
exit /b 1

:pipfailed
echo.
echo [QuickNote] Package install failed. See README (Install) for proxy / trusted-host options.
pause
exit /b 1
