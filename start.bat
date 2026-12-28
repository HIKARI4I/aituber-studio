@echo off
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set "VPY=%~dp0.venv\Scripts\python.exe"
rem conda's Python needs its DLL folder on PATH (otherwise SSL fails in pip)
if exist "%USERPROFILE%\miniconda3\Library\bin" set "PATH=%PATH%;%USERPROFILE%\miniconda3\Library\bin"
if exist "%USERPROFILE%\anaconda3\Library\bin" set "PATH=%PATH%;%USERPROFILE%\anaconda3\Library\bin"

rem ---- 1st run: create venv and install packages ----
if exist "%VPY%" goto :config

echo [setup] Creating Python environment ^(first run only, takes a few minutes^)...
call :try_venv py -3
if not exist "%VPY%" call :try_venv python
if not exist "%VPY%" call :try_venv "%USERPROFILE%\miniconda3\python.exe"
if not exist "%VPY%" call :try_venv "%USERPROFILE%\anaconda3\python.exe"
if not exist "%VPY%" call :try_venv "%LOCALAPPDATA%\Programs\Python\Python313\python.exe"
if not exist "%VPY%" call :try_venv "%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
if not exist "%VPY%" call :try_venv "%LOCALAPPDATA%\Programs\Python\Python311\python.exe"
if not exist "%VPY%" (
  echo [error] Python 3.11+ was not found. Install it from https://www.python.org/ and run this again.
  pause
  exit /b 1
)
"%VPY%" -m pip install --upgrade pip
:config
rem ---- create config.yaml on first run ----
if exist "config.yaml" goto :run
copy /Y "config.example.yaml" "config.yaml" >nul
:run
rem ---- install packages added in updates (quick when nothing changed) ----
"%VPY%" -m app.deps
if errorlevel 1 (
  pause
  exit /b 1
)
echo Starting AITuber server... ^(close this window to stop^)
"%VPY%" -m app --open %*
rem stop here only when something went wrong, so the error stays visible
if errorlevel 1 pause
exit /b 0

rem ---- try one Python candidate: %* = command ----
:try_venv
%* -c "import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>nul
if errorlevel 1 exit /b 0
echo [setup] Using: %*
%* -m venv .venv
exit /b 0
