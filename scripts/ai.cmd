@echo off
rem Starts a Claude connected to the running AIC core. It cannot see this project's documents or memory, and runs from an empty folder outside the project.
set "CONFIG=%~dp0..\data\mcp.json"
if not exist "%CONFIG%" (
  echo Start the core first: npm start
  exit /b 1
)
set "TRY=%USERPROFILE%\aic-try"
if not exist "%TRY%" mkdir "%TRY%"
cd /d "%TRY%"
claude --strict-mcp-config --mcp-config "%CONFIG%" --tools "" --setting-sources "" --allowedTools "mcp__aic__*" %*
