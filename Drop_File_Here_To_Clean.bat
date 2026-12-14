@echo off
title Quick Clean - Gemini & Veo Watermark Remover
if "%~1"=="" (
    echo Drag and drop any Gemini image, Veo video, or folder onto this .bat file!
    echo Output will be saved inside a "no watermark" folder right beside the original.
    pause
    exit /b 0
)
python "%~dp0quick_clean.py" %*
echo.
pause
