@echo off
cd /d "%~dp0"
title Irodori-TTS (AITuber)
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set "HF_HOME=%~dp0hf"
rem after setup the models are on disk, so do not ask Hugging Face every time (faster start)
if exist "%~dp0.ready" set HF_HUB_OFFLINE=1
if exist "%~dp0mingit\cmd" set "PATH=%~dp0mingit\cmd;%PATH%"
if exist "%~dp0src\.venv\Scripts\python.exe" goto :run
echo [error] Irodori-TTS is not installed yet. Run setup_irodori.bat first.
pause
exit /b 1
:run
"%~dp0src\.venv\Scripts\python.exe" "%~dp0irodori_server.py" %*
if errorlevel 1 pause
