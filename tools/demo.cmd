@echo off
setlocal
pushd "%~dp0.." || exit /b 1
if not exist ".venv\Scripts\python.exe" goto missing
if not exist ".local\lab\OnceSeen\_internal\lab.flag" goto missing
echo OnceSeen - offline article demo. Close the search tab to exit.
if "%~1"=="--first" (
  ".venv\Scripts\python.exe" -B tests\run_browser.py --first
) else if "%~1"=="--check-first" (
  ".venv\Scripts\python.exe" -B tests\run_browser.py --check-first
) else if "%~1"=="--evidence" (
  ".venv\Scripts\python.exe" -B tests\run_browser.py --history
) else if "%~1"=="--check-evidence" (
  ".venv\Scripts\python.exe" -B tests\run_browser.py --check-history
) else if "%~1"=="--check" (
  ".venv\Scripts\python.exe" -B tests\run_browser.py --check-demo
) else (
  ".venv\Scripts\python.exe" -B tests\run_browser.py --demo
)
if errorlevel 1 goto failed
popd
exit /b 0

:missing
echo Build the test bundle first. See docs\development.md
:failed
popd
pause
exit /b 1
