# Exercises the updater's actual run body with fake API/process/clock operations.
# No app is closed, installer run, or live database opened.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
$source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'apply-update.ps1') -Raw
$tokens = $null; $parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
foreach ($name in @('Restore-StartHold', 'Assert-ProgramPaths', 'Get-Busy')) {
  $definition = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name }, $true)
  . ([scriptblock]::Create($definition.Extent.Text))
}
$body = $source.Substring($source.IndexOf('# ---------- The updater ----------'))
$body = $body.Substring(0, $body.LastIndexOf("if (`$result.outcome -in"))
$body = $body.Replace('Local\RelayDesktopApplyUpdate', ('Local\RelayUpdateTest-' + [guid]::NewGuid().ToString('N')))
$runBody = [scriptblock]::Create($body)
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('relay-updater-tests-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture | Out-Null
New-Item -ItemType File -Path (Join-Path $fixture 'fake.exe') | Out-Null
$ResultFile = Join-Path $fixture 'result.json'
$Database = Join-Path $fixture 'unused.sqlite'
$MaxWaitMinutes = 1; $PollSeconds = 1
$checks = @()
function Assert-True($Value, [string]$Message) { if (-not $Value) { throw $Message } }

# Mock every operation the run body could use to touch Relay before installing.
function Write-Log([string]$Message) {}
function Get-Plan { [pscustomobject]@{ Receipt = @{sha256='fixture'}; Exe=(Join-Path $fixture 'fake.exe'); InstallDir=$fixture } }
function Get-Placement($Plan) { [pscustomobject]@{ ancestors=@('test'); inAnyJob=$false; sharesJobWithRelayBackend=$false; session=1; relaySession=1; descendsFromRelay=$false } }
function Invoke-Preflight($Plan) { [pscustomobject]@{ drift=1; keys=@{mismatches=61} } }
function Test-Artifact($Plan) {}
function Get-Date { $script:tick = $script:tick.AddSeconds(10); $script:tick }
function Start-Sleep { param($Seconds, $Milliseconds) }
function Get-Api { [pscustomobject]@{Base='mock'; Token='mock'} }
function Get-RelayProcesses($Plan) { if (-not $script:closedMock) { [pscustomobject]@{ProcessId=123} } }
function Invoke-Db($Plan, $Arguments) {
  if ($Arguments[0] -eq 'backup') { throw 'simulated backup failure' }
  [pscustomobject]@{runningTurns=0; runningTasks=$(if($script:scenario -eq 'busy'){1}else{0}); queuedTasks=0}
}
function Invoke-RestMethod { param($Uri, $TimeoutSec)
  [pscustomobject]@{slots=@{used=$(if($script:scenario -eq 'busy'){1}else{0})}; hold=$script:mockHold}
}
function Format-Busy($Busy) { 'mock work state' }
function Send-Api($Api, $Name, $Json) {
  if ($Name -eq 'hold') {
    $script:holdCalls += $Json
    $script:mockHold = ($Json | ConvertFrom-Json).hold
    return [pscustomobject]@{running=0}
  }
  if ($Name -ne 'desktop/close') { throw 'Unexpected API call' }
  $script:closeCalls++
  if ($script:scenario -eq 'closed-response-lost') { $script:closedMock=$true; throw 'simulated lost response after close' }
  if ($script:scenario -eq 'close-response-lost') { throw 'simulated lost response' }
  if ($script:scenario -eq 'backup-failure') { $script:closedMock=$true }
}
function Start-Relay($Plan) { $script:reopened++; $script:closedMock=$false }
function Wait-RelayReady($Plan, $Seconds) { $true }
function Start-Process { throw 'Test must never run an installer or launch a process' }
function Stop-Process { throw 'Test must never kill a process' }

foreach ($case in @('busy', 'close-timeout', 'close-timeout-held', 'close-response-lost', 'closed-response-lost', 'backup-failure')) {
  $script:scenario=$case; $script:tick=[datetime]'2026-01-01'; $script:closedMock=$false
  $script:mockHold=$case -eq 'close-timeout-held'; $script:holdCalls=@(); $script:closeCalls=0; $script:reopened=0
  . $runBody
  $saved = Get-Content -LiteralPath $ResultFile -Raw | ConvertFrom-Json
  Assert-True ($saved.outcome -eq 'failed') "$case did not fail safely"
  if ($case -eq 'busy') {
    Assert-True ($script:closeCalls -eq 0 -and $script:holdCalls.Count -eq 0) 'Busy app was touched'
  } elseif ($case -in @('backup-failure', 'closed-response-lost')) {
    Assert-True ($script:reopened -eq 1) 'Closed app was not reopened after backup failure'
  } else {
    $expected = if($case -eq 'close-timeout-held') {'{"hold":true}'} else {'{"hold":false}'}
    Assert-True ($script:holdCalls.Count -eq 2 -and $script:holdCalls[-1] -eq $expected) "$case did not restore the prior hold"
    Assert-True ($script:reopened -eq 0) 'Still-running app was launched twice'
  }
  $checks += $case
}

# The path guard must reject an arbitrary backup directory, even if it exists.
$DataDir = $fixture
$badPlan = [pscustomobject]@{InstallDir=$fixture}
$rejected=$false
try { Assert-ProgramPaths $badPlan $fixture } catch { $rejected=$true }
Assert-True $rejected 'Unexpected recursive-copy path was accepted'
$checks += 'reject-unexpected-recursive-path'
[pscustomobject]@{passed=$checks.Count; checks=$checks; fixture=$fixture} | ConvertTo-Json
