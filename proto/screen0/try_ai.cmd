@echo off
rem Starts a Claude that cannot see this project's documents or memory, from an empty folder outside the project.
set "HERE=%~dp0"
set "TRY=%USERPROFILE%\aic-try"
if not exist "%TRY%" mkdir "%TRY%"
cd /d "%TRY%"
claude --strict-mcp-config --mcp-config "%HERE%mcp.json" --tools "" --setting-sources "" --allowedTools "mcp__aic__*" %*
