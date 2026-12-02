# 켜 둔 AIC 코어에 이어진 작업 AI 를 켠다. 저장소를 어느 경로에 두어도 된다(035 13절).
# 프로젝트 밖의 빈 폴더(%USERPROFILE%\aic-try)에서 켜서 개발용 지시문과 메모리가 이 AI 에게 읽히지 않게 한다.
# AI 는 aic watch 를 백그라운드로 켜 두고, 사람이 화면에서 옮기기를 고르면 answer_switch 로 답한다.
#   .\scripts\novel-ai.ps1                         # 소설 작업 doc-2
#   .\scripts\novel-ai.ps1 -Document doc-3 -Title 디자인
param(
  [string]$Document = 'doc-2',
  [string]$Title = '소설',
  [int]$Port = 4320
)
$repo = (Resolve-Path (Split-Path -Parent $PSScriptRoot)).Path -replace '\\', '/'
$config = "$repo/data/mcp.json"
if (-not (Test-Path $config)) {
  Write-Error "코어를 먼저 켭니다: .\scripts\server.ps1 ($config 가 없습니다)"
  exit 1
}
if ($repo -match ' ') {
  Write-Error "저장소 경로에 빈칸이 있으면 watch 명령 허용 규칙이 맞지 않습니다. 빈칸 없는 경로로 옮깁니다: $repo"
  exit 1
}
$work = Join-Path $env:USERPROFILE 'aic-try'
New-Item -ItemType Directory -Force $work | Out-Null
Set-Location $work
$w = "node --import file:///$repo/node_modules/tsx/dist/esm/index.mjs $repo/packages/cli/src/aic.ts watch --port $Port --document $Document --data $repo/data"
$prompt = "너는 $Title 작업($Document)을 함께하는 AI 다. 먼저 read_changes 로 작업을 읽는다. 그다음 아래 명령을 Bash 의 백그라운드 실행으로 한 번 켜 둔다. 사람이 화면에서 옮기기를 고르면 이 명령이 끝나면서 무엇을 할지 알려 준다. 그 글대로 answer_switch 로 답하고, 답한 뒤 같은 명령을 다시 백그라운드로 켠다. 명령: $w"
# 프롬프트가 맨 앞이어야 한다. --allowedTools 는 뒤의 값을 모두 도구 이름으로 받는다
claude $prompt --strict-mcp-config --mcp-config $config --setting-sources '' --tools Bash --allowedTools 'mcp__aic__*' "Bash($w*)"
