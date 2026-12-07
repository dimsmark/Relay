@echo off
cd /d "%~dp0"
rem Relay exits with code 75 when you restart it from the app; this loop starts it again in this window.
set RELAY_SUPERVISED=1
node server.mjs --open
:again
if errorlevel 75 if not errorlevel 76 (
  set RELAY_RESTARTING=1
  node server.mjs
  goto again
)
if errorlevel 1 pause
