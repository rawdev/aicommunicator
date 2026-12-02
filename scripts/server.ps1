# AIC 코어(기본 4320)를 켠다. 저장소를 어느 경로에 두어도 된다.
# 작업물은 data\aic.sqlite 에만 저장되고 자동 백업은 없다(032 35.5절). 끌 때는 Ctrl+C 다.
#   .\scripts\server.ps1
param(
  [int]$Port = 4320
)
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
$nodeArgs = @('--import', 'tsx', 'packages/core/src/main.ts', '--port', "$Port")
node @nodeArgs
