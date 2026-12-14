@echo off
title Gemini Watermark Studio (Local & Ad-Free)
cd /d "%~dp0"
python "%~dp0server.py"
if errorlevel 1 (
    echo.
    echo Python is required to run the local server.
    pause
)
