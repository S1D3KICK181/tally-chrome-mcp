@echo off
REM Script to launch Google Chrome with Remote Debugging enabled on port 9222
echo Starting Google Chrome with Remote Debugging on port 9222...

REM Check standard Chrome installation locations
IF EXIST "C:\Program Files\Google\Chrome\Application\chrome.exe" (
    SET CHROME_PATH="C:\Program Files\Google\Chrome\Application\chrome.exe"
) ELSE IF EXIST "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" (
    SET CHROME_PATH="C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
) ELSE IF EXIST "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" (
    SET CHROME_PATH="%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"
) ELSE (
    echo [ERROR] Google Chrome executable not found in standard paths.
    echo Please start Chrome manually with: chrome.exe --remote-debugging-port=9222 --user-data-dir="%TEMP%\chrome-debug-profile"
    pause
    exit /b 1
)

start "" %CHROME_PATH% --remote-debugging-port=9222 --user-data-dir="%TEMP%\chrome-debug-profile" --no-first-run --no-default-browser-check

echo Google Chrome launched with debugging port 9222!
echo You can verify by opening http://127.0.0.1:9222/json in any browser.
