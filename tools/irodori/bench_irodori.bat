@echo off
cd /d "%~dp0"
title Irodori-TTS speed test
call "%~dp0start_irodori.bat" --bench
pause
