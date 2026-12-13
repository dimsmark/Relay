<#
Installs the rebuilt Relay Desktop over the running installation, from outside the app.

Relay Desktop owns its agents through a Windows Job Object, so anything an agent starts dies when
Relay closes. -Launch therefore starts the updater through WMI, which creates it outside that job.

  -Check     Read-only preflight: installer hash, staged manifest, running work, recovery keys.
  -JobProbe  Start a harmless detached process the same way -Launch does and report where it runs.
  -Launch    Run the preflight, then start the detached updater (-Run) and return immediately.
  -Run       The updater itself. Waits until Relay is idle, backs up, closes, installs, reopens, verifies.

Nothing is changed by -Check or -JobProbe. Log: desktop/evidence/update/apply-update.log
#>
[CmdletBinding()]
param(
  [switch]$Check,
  [switch]$JobProbe,
  [switch]$Launch,
  [switch]$Run,
  [switch]$ProbeChild,
  [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'Relay'),
  [int]$MaxWaitMinutes = 360,
  [int]$PollSeconds = 15
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

$Root = Split-Path -Parent $PSScriptRoot
$EvidenceDir = Join-Path $PSScriptRoot 'evidence\update'
$LogFile = Join-Path $EvidenceDir 'apply-update.log'
$ResultFile = Join-Path $EvidenceDir 'apply-update-result.json'
$ProbeFile = Join-Path $EvidenceDir 'job-probe.json'
$DbHelper = Join-Path $PSScriptRoot 'apply-update-db.mjs'
$Database = Join-Path $DataDir 'relay.sqlite'
New-Item -ItemType Directory -Force $EvidenceDir | Out-Null

function Write-Log([string]$Message) {
  $line = '{0} [{1}] {2}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $PID, $Message
  Add-Content -LiteralPath $LogFile -Value $line -Encoding utf8
  # Not Write-Output: that would add the line to the return value of whichever function is logging.
  Write-Host $line
}
function Get-Sha256([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }

# ---------- What is being installed, and where ----------
function Get-Plan {
  $receipt = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'build-receipt.json') -Raw | ConvertFrom-Json
  $entry = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' |
    ForEach-Object { Get-ItemProperty $_.PSPath } |
    Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -eq 'Relay Desktop' } | Select-Object -First 1
  if (-not $entry) { throw 'Relay Desktop is not installed for this user (no uninstall entry).' }
  $installDir = $entry.InstallLocation.Trim('"')
  $bundled = Join-Path $PSScriptRoot 'resources\runtime\node.exe'
  $node = if (Test-Path -LiteralPath $bundled) { $bundled } else { (Get-Command node.exe).Source }
  [pscustomobject]@{
    Receipt        = $receipt
    Installer      = Join-Path $Root ($receipt.artifact -replace '/', '\')
    StagedManifest = Join-Path $PSScriptRoot 'resources\manifest.json'
    BuiltExe       = if ($receipt.PSObject.Properties['nativeArtifact']) { Join-Path $Root ($receipt.nativeArtifact -replace '/', '\') } else { Join-Path $PSScriptRoot 'app\target\release\relay-desktop.exe' }
    InstallDir     = $installDir
    Exe            = Join-Path $installDir 'relay-desktop.exe'
    Node           = $node
  }
}

function Invoke-Db([object]$Plan, [string[]]$Arguments) {
  # Windows PowerShell turns a native program's stderr into errors; they must not stop the script here.
  $ErrorActionPreference = 'Continue'
  $output = & $Plan.Node $DbHelper @Arguments 2>&1
  $ErrorActionPreference = 'Stop'
  $text = ($output | ForEach-Object { "$_" }) -join "`n"
  if ($LASTEXITCODE -ne 0) { throw "Database helper failed ($($Arguments[0])): $text" }
  ($output | Select-Object -Last 1 | ForEach-Object { "$_" }) | ConvertFrom-Json
}

# ---------- Installer and staged files must be the audited build ----------
function Test-Artifact([object]$Plan) {
  if (-not (Test-Path -LiteralPath $Plan.Installer)) { throw "Installer not found: $($Plan.Installer)" }
  $size = (Get-Item -LiteralPath $Plan.Installer).Length
  if ($size -ne [int64]$Plan.Receipt.bytes) { throw "Installer size $size differs from the build receipt ($($Plan.Receipt.bytes))." }
  $hash = Get-Sha256 $Plan.Installer
  if ($hash -ne $Plan.Receipt.sha256) { throw "Installer hash $hash differs from the build receipt ($($Plan.Receipt.sha256))." }
  $manifestHash = Get-Sha256 $Plan.StagedManifest
  if ($manifestHash -ne $Plan.Receipt.manifestSha256) { throw "Staged manifest hash $manifestHash differs from the build receipt ($($Plan.Receipt.manifestSha256))." }
  Write-Log "Installer matches the build receipt: $hash ($size bytes). Staged manifest matches."
}

# ---------- The running app ----------
function Get-RelayProcesses([object]$Plan) {
  # WMI can omit processes even when local process enumeration still sees them.
  # Never mistake that for an idle/closed app and install over active work.
  @(Get-Process -Name 'relay-desktop' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ($_.Path -ieq $Plan.Exe) } | ForEach-Object {
    [pscustomobject]@{ ProcessId = $_.Id; ExecutablePath = $_.Path; SessionId = $_.SessionId }
  })
}
function Get-Api {
  $file = Join-Path $DataDir 'desktop.json'
  if (-not (Test-Path -LiteralPath $file)) { return $null }
  $port = (Get-Content -LiteralPath $file -Raw | ConvertFrom-Json).port
  $base = "http://127.0.0.1:$port"
  try {
    $state = Invoke-RestMethod -Uri "$base/api/desktop/state" -TimeoutSec 10
    if (-not $state.token) { return $null }
    [pscustomobject]@{ Base = $base; Token = $state.token }
  } catch { $null }
}
function Send-Api([object]$Api, [string]$Name, [string]$Json) {
  Invoke-RestMethod -Uri "$($Api.Base)/api/$Name" -Method Post -ContentType 'application/json' -Headers @{ 'X-Relay-Token' = $Api.Token } -Body $Json -TimeoutSec 20
}
# Work in progress, from the app's own queue and from the database. Both must be empty.
function Get-Busy([object]$Plan, [object]$Api) {
  $db = Invoke-Db $Plan @('busy', $Database)
  $slots = $null; $held = $false
  if ($Api) {
    $state = Invoke-RestMethod -Uri "$($Api.Base)/api/state" -TimeoutSec 20
    $slots = [int]$state.slots.used; $held = $state.hold -eq $true
  }
  [pscustomobject]@{
    Hold = $held
    Slots = $slots; RunningTurns = [int]$db.runningTurns; RunningTasks = [int]$db.runningTasks; QueuedTasks = [int]$db.queuedTasks
    Idle  = (($slots -eq $null -or $slots -eq 0) -and $db.runningTurns -eq 0 -and $db.runningTasks -eq 0 -and $db.queuedTasks -eq 0)
  }
}
function Format-Busy([object]$Busy) {
  "queue slots in use: $($Busy.Slots); running turns: $($Busy.RunningTurns); running tasks: $($Busy.RunningTasks); queued tasks: $($Busy.QueuedTasks)"
}

# ---------- Where this process runs ----------
Add-Type -Namespace RelayUpdate -Name Native -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool QueryInformationJobObject(IntPtr job, int infoClass, IntPtr info, int length, out int returned);
[DllImport("kernel32.dll")] public static extern IntPtr GetCurrentProcess();
'@
function Get-Placement([object]$Plan) {
  $inJob = $false
  [void][RelayUpdate.Native]::IsProcessInJob([RelayUpdate.Native]::GetCurrentProcess(), [IntPtr]::Zero, [ref]$inJob)
  $jobPids = @()
  if ($inJob) {
    # JobObjectBasicProcessIdList (3) for the job this process is in: two DWORD counts, then pointer-sized ids.
    $size = 8 + 4096 * [IntPtr]::Size
    $buffer = [Runtime.InteropServices.Marshal]::AllocHGlobal($size)
    try {
      $returned = 0
      if ([RelayUpdate.Native]::QueryInformationJobObject([IntPtr]::Zero, 3, $buffer, $size, [ref]$returned)) {
        $count = [Runtime.InteropServices.Marshal]::ReadInt32($buffer, 4)
        for ($i = 0; $i -lt $count; $i++) { $jobPids += [int][Runtime.InteropServices.Marshal]::ReadIntPtr($buffer, 8 + $i * [IntPtr]::Size) }
      }
    } finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($buffer) }
  }
  $all = @{}
  Get-CimInstance Win32_Process | ForEach-Object { $all[[int]$_.ProcessId] = $_ }
  $ancestors = @(); $cursor = $PID; $seen = @{}
  while ($all.ContainsKey($cursor) -and -not $seen.ContainsKey($cursor)) {
    $seen[$cursor] = $true
    $parent = [int]$all[$cursor].ParentProcessId
    if (-not $all.ContainsKey($parent) -or $all[$parent].CreationDate -gt $all[$cursor].CreationDate) { break }
    $ancestors += $all[$parent].Name; $cursor = $parent
  }
  $relay = @(Get-RelayProcesses $Plan)
  $relayPids = @($relay | ForEach-Object { [int]$_.ProcessId })
  # The backend (node) is the process Relay assigns to its job; agents inherit it from there.
  $backendPids = @($all.Values | Where-Object { $relayPids -contains [int]$_.ParentProcessId -and $_.Name -eq 'node.exe' } | ForEach-Object { [int]$_.ProcessId })
  $session = (Get-Process -Id $PID).SessionId
  [pscustomobject]@{
    pid = $PID; ancestors = $ancestors; inAnyJob = $inJob; jobProcessCount = $jobPids.Count
    sharesJobWithRelayBackend = [bool](@($jobPids | Where-Object { $backendPids -contains $_ }).Count)
    descendsFromRelay = ($ancestors -contains 'relay-desktop.exe')
    session = $session
    relaySession = $(if ($relay.Count) { [int]$relay[0].SessionId } else { $null })
    localAppData = $env:LOCALAPPDATA; user = $env:USERNAME
    relayVariables = @(Get-ChildItem Env: | Where-Object { $_.Name -like 'RELAY_*' } | ForEach-Object { $_.Name })
  }
}
function Start-Detached([string]$Mode) {
  $command = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" {1} -DataDir "{2}" -MaxWaitMinutes {3} -PollSeconds {4}' -f $PSCommandPath, $Mode, $DataDir, $MaxWaitMinutes, $PollSeconds
  $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
  $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $command; CurrentDirectory = $Root; ProcessStartupInformation = $startup }
  if ($created.ReturnValue -ne 0) { throw "Windows could not start the detached process (Win32_Process.Create returned $($created.ReturnValue))." }
  [int]$created.ProcessId
}

# ---------- Recovery keys ----------
function Get-Keys([object]$Plan, [string]$File) { Invoke-Db $Plan @('keys', $File) }
function Format-Keys([object]$Keys) {
  $t51 = if ($Keys.task51) { "task 51 parent $($Keys.task51.parent) key $($Keys.task51.request_key)" } else { 'task 51 absent' }
  $r259 = if ($Keys.recover259) { "recover:259 held by task $($Keys.recover259.id)" } else { 'no recover:259 row' }
  "$($Keys.mismatches) mismatched recovery keys; $t51; $r259"
}

# ---------- Installed files against the staged build ----------
function Test-Installed([object]$Plan) {
  $problems = @()
  $resources = Join-Path $Plan.InstallDir 'resources'
  $installedManifest = Join-Path $resources 'manifest.json'
  if (-not (Test-Path -LiteralPath $installedManifest)) { return @('installed manifest.json is missing') }
  if ((Get-Sha256 $installedManifest) -ne $Plan.Receipt.manifestSha256) { $problems += 'installed manifest.json differs from the build receipt' }
  $manifest = Get-Content -LiteralPath $Plan.StagedManifest -Raw | ConvertFrom-Json
  foreach ($file in $manifest.files) {
    $path = Join-Path $resources ($file.path -replace '/', '\')
    if (-not (Test-Path -LiteralPath $path)) { $problems += "missing $($file.path)" }
    elseif ((Get-Sha256 $path) -ne $file.sha256) { $problems += "differs $($file.path)" }
  }
  $node = Join-Path $resources 'runtime\node.exe'
  if (-not (Test-Path -LiteralPath $node) -or (Get-Sha256 $node) -ne $manifest.runtime.sha256) { $problems += 'bundled Node runtime differs from the manifest' }
  if ($Plan.Receipt.PSObject.Properties['nativeSha256']) {
    if ((Get-Sha256 $Plan.Exe) -ne $Plan.Receipt.nativeSha256) { $problems += 'relay-desktop.exe differs from the receipt' }
  } elseif (Test-Path -LiteralPath $Plan.BuiltExe) {
    $builtNewer = (Get-Item -LiteralPath $Plan.BuiltExe).LastWriteTimeUtc -gt (Get-Item -LiteralPath $Plan.Installer).LastWriteTimeUtc
    if (-not $builtNewer -and (Get-Sha256 $Plan.Exe) -ne (Get-Sha256 $Plan.BuiltExe)) { $problems += 'relay-desktop.exe differs from the built executable' }
  }
  $problems
}

function Start-Relay([object]$Plan) {
  # The app must not inherit an agent's or a test's settings.
  Get-ChildItem Env: | Where-Object { $_.Name -like 'RELAY_*' -or $_.Name -eq 'STUDIO_WIDGET_PORT' } | ForEach-Object { Remove-Item -LiteralPath "Env:$($_.Name)" }
  Start-Process -FilePath $Plan.Exe -WorkingDirectory $Plan.InstallDir -WindowStyle Hidden | Out-Null
}

# /MIR and recursive cleanup must only touch the exact directories used for this update.
function Assert-ProgramPaths([object]$Plan, [string]$Rollback) {
  $install = (Resolve-Path -LiteralPath $Plan.InstallDir).ProviderPath.TrimEnd('\')
  $expected = [IO.Path]::GetFullPath($Plan.InstallDir).TrimEnd('\')
  $copy = (Resolve-Path -LiteralPath $Rollback).ProviderPath.TrimEnd('\')
  $temp = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).ProviderPath.TrimEnd('\')
  if ($install -ine $expected -or (Split-Path -Leaf $install) -ine 'Relay Desktop' -or
      (Split-Path -Parent $copy) -ine $temp -or (Split-Path -Leaf $copy) -notmatch '^relay-desktop-rollback-\d{8}-\d{6}$') {
    throw 'Unexpected install or rollback path; refusing recursive file changes.'
  }
  foreach ($folder in @($install, $copy)) {
    if ((Get-Item -LiteralPath $folder).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw "Refusing recursive file changes through a linked directory: $folder"
    }
  }
  $data = (Resolve-Path -LiteralPath $DataDir).ProviderPath.TrimEnd('\')
  if ($data -ieq $install -or $data.StartsWith($install + '\', [StringComparison]::OrdinalIgnoreCase) -or
      $data -ieq $copy -or $data.StartsWith($copy + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The data folder overlaps a program-update path.'
  }
}

function Restore-StartHold {
  if ($script:holdApi) {
    $json = if ($script:previousHold) { '{"hold":true}' } else { '{"hold":false}' }
    [void](Send-Api $script:holdApi 'hold' $json)
    $script:holdApi = $null
    Write-Log "Restored the previous new-start hold: $script:previousHold."
  }
}
function Wait-RelayReady([object]$Plan, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (@(Get-RelayProcesses $Plan).Count -and (Get-Api)) { return $true }
    Start-Sleep -Seconds 2
  }
  $false
}

function Invoke-Preflight([object]$Plan) {
  Write-Log "Install folder: $($Plan.InstallDir). Data folder: $DataDir. Node: $($Plan.Node)."
  Test-Artifact $Plan
  if (-not (Test-Path -LiteralPath $Database)) { throw "Database not found: $Database" }
  $drift = @(Test-Installed $Plan)
  Write-Log "Installed files that differ from the new build: $($drift.Count)$(if ($drift.Count) { ' (expected before the update)' } else { ' (the new build is already installed)' })."
  $relay = @(Get-RelayProcesses $Plan); $api = Get-Api
  Write-Log "Relay Desktop processes: $($relay.Count). Backend reachable: $([bool]$api)."
  $busy = Get-Busy $Plan $api
  Write-Log "Work in progress - $(Format-Busy $busy). Idle: $($busy.Idle)."
  $copy = Join-Path ([IO.Path]::GetTempPath()) ("relay-update-check-{0}.sqlite" -f [guid]::NewGuid().ToString('N'))
  try {
    $made = Invoke-Db $Plan @('backup', $Database, $copy)
    $keys = Get-Keys $Plan $copy
    Write-Log "Backup path works ($($made.bytes) bytes, $($made.tasks) tasks, integrity $($made.integrity)). Keys now: $(Format-Keys $keys)."
  } finally {
    # Only the temporary copy this function created.
    foreach ($suffix in '', '-wal', '-shm') { if (Test-Path -LiteralPath ($copy + $suffix)) { Remove-Item -LiteralPath ($copy + $suffix) -Force } }
  }
  [pscustomobject]@{ drift = $drift.Count; relayRunning = $relay.Count; backend = [bool]$api; busy = $busy; keys = $keys }
}

# =====================================================================================
if ($ProbeChild) {
  $plan = Get-Plan
  Get-Placement $plan | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $ProbeFile -Encoding utf8
  exit 0
}

if ($JobProbe) {
  $plan = Get-Plan
  Write-Output '--- this process ---'
  Get-Placement $plan | ConvertTo-Json -Depth 4
  if (Test-Path -LiteralPath $ProbeFile) { Remove-Item -LiteralPath $ProbeFile -Force }
  $child = Start-Detached '-ProbeChild'
  for ($i = 0; $i -lt 60 -and -not (Test-Path -LiteralPath $ProbeFile); $i++) { Start-Sleep -Milliseconds 500 }
  if (-not (Test-Path -LiteralPath $ProbeFile)) { throw "The detached probe (pid $child) did not report." }
  Start-Sleep -Milliseconds 300
  Write-Output '--- detached process ---'
  Get-Content -LiteralPath $ProbeFile -Raw
  exit 0
}

if ($Check) {
  Write-Log '=== Check (read-only) ==='
  [void](Invoke-Preflight (Get-Plan))
  Write-Log 'Check finished. Nothing was changed.'
  exit 0
}

if ($Launch) {
  Write-Log '=== Launch ==='
  $plan = Get-Plan
  $pre = Invoke-Preflight $plan
  if ($pre.drift -eq 0 -and $pre.keys.mismatches -eq 0) { Write-Log 'The new build is already installed and the keys are repaired. Nothing to do.'; exit 0 }
  $child = Start-Detached '-Run'
  Write-Log "Updater started outside Relay as process $child. It waits until Relay has no running work (up to $MaxWaitMinutes minutes), then installs. Progress: $LogFile"
  exit 0
}

if (-not $Run) {
  Write-Output 'Usage: apply-update.ps1 -Check | -JobProbe | -Launch   (see the comment at the top of the file)'
  exit 2
}

# ---------- The updater ----------
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\RelayDesktopApplyUpdate', [ref]$created)
if (-not $created) { Write-Log 'Another updater is already running. This one exits.'; exit 3 }

$result = [ordered]@{ started = (Get-Date).ToString('o'); outcome = 'failed'; steps = @() }
function Add-Step([string]$Name, [string]$Detail) { $script:result.steps += [ordered]@{ step = $Name; detail = $Detail; at = (Get-Date).ToString('o') }; Write-Log "$Name - $Detail" }
function Save-Result { $script:result.finished = (Get-Date).ToString('o'); $script:result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $ResultFile -Encoding utf8 }

$plan = $null; $closed = $false; $closeRequested = $false; $installStarted = $false; $rollback = $null; $holdApi = $null; $previousHold = $false
$startedAt = Get-Date
try {
  Write-Log '=== Run ==='
  $plan = Get-Plan
  $place = Get-Placement $plan
  Add-Step 'placement' ("ancestors: {0}; in a job: {1}; shares Relay's job: {2}; session {3} (Relay {4})" -f ($place.ancestors -join ' < '), $place.inAnyJob, $place.sharesJobWithRelayBackend, $place.session, $place.relaySession)
  if ($place.descendsFromRelay -or $place.sharesJobWithRelayBackend) { throw 'This updater runs inside Relay and would be killed when Relay closes. Start it with -Launch.' }
  if ($place.relaySession -ne $null -and $place.session -ne $place.relaySession) { throw "This updater runs in session $($place.session), not Relay's session $($place.relaySession); it could not reopen the app on your desktop." }

  $pre = Invoke-Preflight $plan
  $result.before = [ordered]@{ mismatches = $pre.keys.mismatches; filesDiffering = $pre.drift }
  if ($pre.drift -eq 0 -and $pre.keys.mismatches -eq 0) { $result.outcome = 'nothing to do'; Add-Step 'done' 'The new build is already installed and the keys are repaired.'; return }

  # 1. Wait until nothing is running, then hold new starts so nothing begins before the app closes.
  $deadline = $startedAt.AddMinutes($MaxWaitMinutes); $quiet = 0; $lastReport = ''
  while ($true) {
    $relay = @(Get-RelayProcesses $plan); $api = Get-Api
    if (-not $relay.Count) { Add-Step 'idle' 'Relay Desktop is not running.'; break }
    if (-not $api) { throw 'Relay Desktop is running but its backend does not answer; not closing it blind.' }
    $busy = Get-Busy $plan $api
    if ($busy.Idle) { $quiet++ } else { $quiet = 0 }
    $report = Format-Busy $busy
    if ($report -ne $lastReport) { Write-Log "Waiting for Relay to be idle - $report"; $lastReport = $report }
    if ($quiet -ge 2) {
      $previousHold = $busy.Hold
      $holdApi = $api
      $held = Send-Api $api 'hold' '{"hold":true}'
      $again = Get-Busy $plan $api
      if ([int]$held.running -eq 0 -and $again.Idle) { Add-Step 'idle' "No running work; new starts are held. $(Format-Busy $again)"; break }
      Restore-StartHold; $quiet = 0
      Write-Log 'Work started during the final check; released the hold and kept waiting.'
    }
    if ((Get-Date) -gt $deadline) { throw "Relay still had running work after $MaxWaitMinutes minutes. Nothing was changed." }
    Start-Sleep -Seconds $PollSeconds
  }

  # 2. The installer must still be the audited one.
  Test-Artifact $plan
  Add-Step 'hash' "Installer $($plan.Receipt.sha256) matches the build receipt."

  # 3. Close Relay through its own close request, so the backend shuts its database properly.
  if (@(Get-RelayProcesses $plan).Count) {
    $closeRequested = $true
    [void](Send-Api $api 'desktop/close' '{}')
    $until = (Get-Date).AddSeconds(60)
    while (@(Get-RelayProcesses $plan).Count -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 500 }
    if (@(Get-RelayProcesses $plan).Count) { throw 'Relay Desktop did not close within 60 seconds. It was left as it is; nothing was installed.' }
    $holdApi = $null
    Start-Sleep -Seconds 2
    Add-Step 'close' 'Relay Desktop closed.'
  }
  $closed = $true

  # 4. Back up the database and the installed program.
  $stamp = $startedAt.ToString('yyyyMMdd-HHmmss')
  $backup = "$Database.before-update-$stamp"
  $made = Invoke-Db $plan @('backup', $Database, $backup)
  if ($made.integrity -ne 'ok') { throw "The database backup failed its integrity check: $backup" }
  $result.databaseBackup = $backup
  Add-Step 'backup' "Database copied to $backup ($($made.bytes) bytes, $($made.tasks) tasks, integrity ok)."
  $rollback = Join-Path ([IO.Path]::GetTempPath()) "relay-desktop-rollback-$stamp"
  if (Test-Path -LiteralPath $rollback) { throw "Program backup already exists: $rollback" }
  New-Item -ItemType Directory -Path $rollback | Out-Null
  Assert-ProgramPaths $plan $rollback
  & robocopy.exe $plan.InstallDir $rollback /E /XJ /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Could not copy the installed program to $rollback (robocopy $LASTEXITCODE)." }
  Add-Step 'program copy' "Installed program copied to $rollback."

  # 5. Install silently.
  $installStarted = $true
  $installer = Start-Process -FilePath $plan.Installer -ArgumentList '/S' -WindowStyle Hidden -PassThru
  [void]$installer.Handle
  if (-not $installer.WaitForExit(20 * 60 * 1000)) { try { $installer.Kill() } catch {}; throw 'The installer did not finish within 20 minutes.' }
  if ($installer.ExitCode -ne 0) { throw "The installer exited with code $($installer.ExitCode)." }
  Add-Step 'install' 'Installer finished with exit code 0.'

  # 6. Installed files must match the staged build before the app is opened.
  $problems = @(Test-Installed $plan)
  if ($problems.Count) { throw "Installed files do not match the staged build: $(($problems | Select-Object -First 8) -join '; ')" }
  Add-Step 'files' "All installed resources, the Node runtime and relay-desktop.exe match the staged build."

  # Keep the bootstrap installer, so the first OTA update can offer the previous version on failure.
  if ($plan.Receipt.version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid bootstrap version in the build receipt.' }
  $keptFolder = Join-Path $DataDir 'updates'
  New-Item -ItemType Directory -Path $keptFolder -Force | Out-Null
  $keptInstaller = Join-Path $keptFolder ("Relay-Desktop_{0}_x64-setup.exe" -f $plan.Receipt.version)
  Copy-Item -LiteralPath $plan.Installer -Destination $keptInstaller -Force
  if ((Get-Sha256 $keptInstaller) -ne $plan.Receipt.sha256) { throw 'The kept bootstrap installer failed its hash check.' }
  Add-Step 'recovery installer' 'Kept the verified bootstrap installer for recovery after a future OTA update.'

  # 7. Reopen and check the startup repair.
  Start-Relay $plan
  if (-not (Wait-RelayReady $plan 180)) { throw 'The updated Relay Desktop did not come up within 3 minutes.' }
  Add-Step 'reopen' 'Updated Relay Desktop is running and its backend answers.'
  Start-Sleep -Seconds 3
  $keys = Get-Keys $plan $Database
  $repairBackup = @(Get-ChildItem -LiteralPath $DataDir -Filter 'relay.sqlite.before-key-repair-*' | Where-Object { $_.LastWriteTime -ge $startedAt } | Sort-Object LastWriteTime | Select-Object -Last 1)
  $result.after = [ordered]@{ mismatches = $keys.mismatches; recover259 = $keys.recover259; task51 = $keys.task51; task259 = $keys.task259; repairBackup = $(if ($repairBackup.Count) { $repairBackup[0].FullName } else { $null }) }
  $failures = @()
  if ($keys.mismatches -ne 0) { $failures += "$($keys.mismatches) mismatched recovery keys remain" }
  if ($keys.recover259) { $failures += "recover:259 is still held by task $($keys.recover259.id)" }
  if ($pre.keys.mismatches -gt 0 -and -not $repairBackup.Count) { $failures += 'the startup repair left no before-key-repair backup' }
  if ($failures.Count) {
    $result.outcome = 'installed, repair not confirmed'
    Add-Step 'keys' "NOT CONFIRMED: $($failures -join '; '). The updated app was left running; the database backup is $backup."
  } else {
    $result.outcome = 'updated'
    Add-Step 'keys' "$(Format-Keys $keys). Startup backup: $($result.after.repairBackup)."
    # The program copy made in step 4 is no longer needed.
    try {
      Assert-ProgramPaths $plan $rollback
      Remove-Item -LiteralPath $rollback -Recurse -Force
    } catch { Write-Log "Update verified; retained program backup because cleanup failed: $($_.Exception.Message)" }
    Add-Step 'done' 'Update applied and verified.'
  }
} catch {
  $problem = $_.Exception.Message
  $result.error = $problem
  Write-Log "FAILED: $problem"
  try { Restore-StartHold } catch { Write-Log "Could not restore the new-start hold: $($_.Exception.Message)" }
  try {
    if ($plan -and $installStarted -and $rollback -and (Test-Path -LiteralPath $rollback)) {
      # Put the previous program back: the install failed, did not match, or the new app would not start.
      Assert-ProgramPaths $plan $rollback
      Get-RelayProcesses $plan | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
      Start-Sleep -Seconds 3
      & robocopy.exe $rollback $plan.InstallDir /MIR /XJ /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
      if ($LASTEXITCODE -ge 8) { Write-Log "Could not restore the previous program from $rollback (robocopy $LASTEXITCODE)." }
      else { $result.outcome = 'failed, previous version restored'; Write-Log "Restored the previous program from $rollback (kept)." }
    }
    if ($plan -and ($closed -or $closeRequested) -and -not @(Get-RelayProcesses $plan).Count -and (Test-Path -LiteralPath $plan.Exe)) {
      Start-Relay $plan
      Write-Log "Reopened Relay Desktop: $(if (Wait-RelayReady $plan 180) { 'running' } else { 'it did not come up; start it from the Start menu' })."
    }
  } catch { Write-Log "Recovery after the failure also failed: $($_.Exception.Message)" }
} finally {
  Save-Result
  Write-Log "Outcome: $($result.outcome). Result: $ResultFile"
  $mutex.ReleaseMutex(); $mutex.Dispose()
}
if ($result.outcome -in 'updated', 'nothing to do') { exit 0 } else { exit 1 }
