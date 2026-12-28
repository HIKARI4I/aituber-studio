@echo off
rem usage: design_voice.bat "voice description in Japanese"  (or run it and type the description)
cd /d "%~dp0"
title Irodori-TTS voice design
set "DESC=%~1"
rem if voice_design.txt exists (UTF-8, Japanese OK), its text is used
if "%DESC%"=="" if exist "%~dp0voice_design.txt" (
  echo Using the description in voice_design.txt  ^(delete the file to type one instead^)
  set "DESC=@%~dp0voice_design.txt"
)
if "%DESC%"=="" set /p "DESC=Describe the voice (Japanese OK): "
call "%~dp0start_irodori.bat" --design "%DESC%" --count 6 --warmup 0
echo Listen to the new folder in voices\candidates and copy the one you like into the voices folder.
pause
