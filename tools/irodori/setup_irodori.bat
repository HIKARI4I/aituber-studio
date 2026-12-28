@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title Irodori-TTS setup (AITuber)
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set "HERE=%~dp0"
set "ROOT=%~dp0..\.."
set "VPY=%ROOT%\.venv\Scripts\python.exe"
set "UV=%ROOT%\.venv\Scripts\uv.exe"
rem keep everything (models, caches, Python) inside this folder so it is easy to delete
set "HF_HOME=%HERE%hf"
set "UV_CACHE_DIR=%HERE%.uv-cache"
set "UV_PYTHON_INSTALL_DIR=%HERE%.uv-python"
set "UV_LINK_MODE=copy"
rem the Irodori-TTS version this setup was tested with
set "IRODORI_COMMIT=89f9d8fbd4d51ea019867ee1197725ede1df13c5"

echo ============================================================
echo  Irodori-TTS setup for AITuber (fast mode)
echo  First time: downloads about 6-8 GB and takes 10-30 minutes.
echo ============================================================
echo.

if not exist "%VPY%" (
  echo [error] Run start.bat once first. It creates the Python environment.
  goto :fail
)

rem ---- 1. uv (Python package manager used by Irodori-TTS)
if exist "%UV%" goto :uv_ok
echo [1/5] Installing uv...
"%VPY%" -m pip install -q --disable-pip-version-check uv
if errorlevel 1 goto :fail
:uv_ok
echo [1/5] uv: OK

rem ---- 2. git (a portable copy is downloaded if git is not installed)
where git >nul 2>nul
if not errorlevel 1 goto :git_ok
if exist "%HERE%mingit\cmd\git.exe" goto :git_path
echo [2/5] Downloading portable Git...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $r=Invoke-RestMethod -Uri 'https://api.github.com/repos/git-for-windows/git/releases/latest' -Headers @{'User-Agent'='aituber-setup'}; $a=$r.assets | Where-Object { $_.name -match '^MinGit-[0-9.]+-64-bit\.zip$' } | Select-Object -First 1; Invoke-WebRequest -Uri $a.browser_download_url -OutFile 'mingit.zip'; Expand-Archive -Path 'mingit.zip' -DestinationPath 'mingit' -Force; Remove-Item 'mingit.zip'"
if errorlevel 1 goto :fail
:git_path
set "PATH=%HERE%mingit\cmd;%PATH%"
:git_ok
echo [2/5] git: OK

rem ---- 3. GPU
set "EXTRA=cpu"
where nvidia-smi >nul 2>nul
if errorlevel 1 goto :gpu_done
set "EXTRA=cu128"
for /f "usebackq tokens=* delims=" %%g in (`nvidia-smi --query-gpu^=name^,driver_version^,memory.total --format^=csv^,noheader`) do echo [3/5] GPU: %%g
set "DRV="
for /f "usebackq tokens=1 delims=." %%v in (`nvidia-smi --query-gpu^=driver_version --format^=csv^,noheader`) do set "DRV=%%v"
if not defined DRV goto :gpu_done
if %DRV% GEQ 570 goto :gpu_done
echo [warn] Your NVIDIA driver (%DRV%) is older than 570. PyTorch for CUDA 12.8 needs 570 or newer.
echo        Update it from https://www.nvidia.com/Download/index.aspx , then run this again.
pause
:gpu_done
if "%EXTRA%"=="cpu" echo [3/5] No NVIDIA GPU found. Installing the CPU version (works, but slow).

rem ---- 4. Irodori-TTS source + PyTorch
if exist "%HERE%src\.git" goto :src_have
echo [4/5] Downloading Irodori-TTS...
git clone https://github.com/Aratako/Irodori-TTS.git "%HERE%src"
if errorlevel 1 goto :fail
:src_have
git -C "%HERE%src" fetch -q origin
git -C "%HERE%src" -c advice.detachedHead=false checkout -q %IRODORI_COMMIT%
if errorlevel 1 echo [warn] Could not select the tested version. Using the current one.
echo [4/5] Installing PyTorch and Irodori-TTS (%EXTRA%). This is the long part...
pushd "%HERE%src"
"%UV%" sync --extra %EXTRA%
set "ERR=%ERRORLEVEL%"
popd
if not "%ERR%"=="0" goto :fail

rem ---- 5. model download, first voice, speed test
echo [5/5] Downloading the voice model, making a first voice and testing the speed...
"%HERE%src\.venv\Scripts\python.exe" "%HERE%irodori_server.py" --setup
if errorlevel 1 goto :fail

echo.
echo ============================================================
echo  Done. Close the AITuber window and run start.bat again.
echo  Select Irodori-TTS in the panel or set tts.engine to irodori.
echo  Voices: tools\irodori\voices   (candidates: voices\candidates)
echo ============================================================
pause
exit /b 0

:fail
echo.
echo [error] Setup stopped. Read the messages above. Running this file again continues from where it stopped.
pause
exit /b 1
