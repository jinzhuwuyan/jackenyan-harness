<#
.SYNOPSIS
  Install (or remove) the user-level scheduled task that backs up the live
  Paseo harness into this repo every N hours.
.DESCRIPTION
  Registers a non-elevated task that runs
      node <harnessRoot>\scripts\sync-harness.mjs --push
  on a repetition trigger and appends timestamped stdout/stderr to
  %USERPROFILE%\.paseo\harness-backup.log.

  Uses Register-ScheduledTask when the ScheduledTasks module is available and
  falls back to schtasks.exe otherwise. No administrator rights are required
  (the task runs only in the current interactive session).
.PARAMETER TaskName
  Task Scheduler name. Default: PaseoHarnessAutoBackup
.PARAMETER IntervalHours
  Backup cadence in hours (1-24). Default: 6
.PARAMETER Uninstall
  Remove the task and exit.
.PARAMETER RunNow
  Start the task immediately (after installing when combined with no other switch).
.PARAMETER DryRun
  Print the exact action/trigger that would be registered; change nothing.
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\install-backup-schedule.ps1 -DryRun
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\install-backup-schedule.ps1 -IntervalHours 6
#>
[CmdletBinding()]
param(
  [string]$TaskName = 'PaseoHarnessAutoBackup',
  [int]$IntervalHours = 6,
  [switch]$Uninstall,
  [switch]$RunNow,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

function Write-Info([string]$Message) { Write-Host "[backup-schedule] $Message" }
function Write-Warn([string]$Message) { Write-Host "[backup-schedule] WARN: $Message" -ForegroundColor Yellow }
function Write-Err([string]$Message) { Write-Host "[backup-schedule] ERROR: $Message" -ForegroundColor Red }

if ($IntervalHours -lt 1 -or $IntervalHours -gt 24) {
  Write-Err "IntervalHours must be between 1 and 24 (got $IntervalHours)."
  exit 2
}
if (-not (Get-Variable -Name IsWindows -ErrorAction SilentlyContinue)) {
  # Windows PowerShell 5.1 has no $IsWindows; this script only makes sense there.
  Write-Info 'Windows PowerShell 5.1 detected.'
} elseif ($IsWindows -eq $false) {
  Write-Err 'This installer is Windows-only. Use scripts/install-backup-schedule.sh on Linux/macOS.'
  exit 2
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$HarnessRoot = Split-Path -Parent $ScriptDir
$SyncScript = Join-Path $ScriptDir 'sync-harness.mjs'
$PaseoHome = Join-Path $env:USERPROFILE '.paseo'
$LogFile = Join-Path $PaseoHome 'harness-backup.log'

if (-not (Test-Path -LiteralPath $SyncScript)) {
  Write-Err "sync script not found: $SyncScript"
  exit 1
}

$NodeCandidates = @()
$NodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if ($NodeCmd) { $NodeCandidates += $NodeCmd.Source }
$NodeCandidates += (Join-Path $PaseoHome 'runtime\node24\node.exe')
$NodeExe = $null
foreach ($candidate in $NodeCandidates) {
  if ($candidate -and (Test-Path -LiteralPath $candidate)) { $NodeExe = $candidate; break }
}
if (-not $NodeExe) {
  Write-Err 'No node.exe found on PATH or in %USERPROFILE%\.paseo\runtime\node24. Install Node 20+ first.'
  exit 1
}

try {
  $ModuleLoaded = Get-Module -ListAvailable -Name ScheduledTasks
} catch {
  $ModuleLoaded = $null
}
$UseCmdlets = $false
if ($ModuleLoaded) {
  Import-Module ScheduledTasks -ErrorAction SilentlyContinue
  if (Get-Command -Name Register-ScheduledTask -ErrorAction SilentlyContinue) { $UseCmdlets = $true }
}

function Get-ExistingTask {
  if ($UseCmdlets) {
    try { return Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch { return $null }
  }
  $null = & schtasks.exe /Query /TN $TaskName 2>$null
  if ($LASTEXITCODE -eq 0) { return [pscustomobject]@{ TaskName = $TaskName } }
  return $null
}

if ($Uninstall) {
  $existing = Get-ExistingTask
  if (-not $existing) {
    Write-Info "Task '$TaskName' is not registered; nothing to remove."
    exit 0
  }
  if ($DryRun) {
    Write-Info '[DryRun] Would remove task.'
    if ($UseCmdlets) { Write-Info "[DryRun]   Unregister-ScheduledTask -TaskName `"$TaskName`" -Confirm:`$false" }
    else { Write-Info "[DryRun]   schtasks.exe /Delete /TN `"$TaskName`" /F" }
    exit 0
  }
  if ($UseCmdlets) {
    try {
      Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    } catch {
      Write-Err "failed to remove task '$TaskName': $($_.Exception.Message)"
      exit 1
    }
  } else {
    & schtasks.exe /Delete /TN $TaskName /F | Out-Null
    if ($LASTEXITCODE -ne 0) {
      Write-Err "schtasks.exe /Delete failed (exit $LASTEXITCODE)."
      exit 1
    }
  }
  Write-Info "Removed task '$TaskName'."
  exit 0
}

# ---------------------------------------------------------------- action body
# The payload is passed as -EncodedCommand so paths with spaces, quotes and
# backslashes never have to survive three layers of quoting. It is written as a
# single-quoted here-string and filled by token replacement, so nothing in it is
# interpolated while this script builds it.
function Quote-PsLiteral([string]$Value) { return "'" + $Value.Replace("'", "''") + "'" }

$payloadTemplate = @'
$ErrorActionPreference = 'Continue'
$logFile = __LOG_FILE__
$nodeExe = __NODE_EXE__
$syncScript = __SYNC_SCRIPT__
$logDir = Split-Path -Parent $logFile
if (-not (Test-Path -LiteralPath $logDir)) { $null = New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
function Write-Log($m) {
  $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  Add-Content -LiteralPath $logFile -Value ($stamp + ' ' + [string]$m) -Encoding UTF8
}
Write-Log '[scheduled] sync-harness --push start'
$code = 1
try {
  & $nodeExe $syncScript --push 2>&1 | ForEach-Object { Write-Log $_ }
  $code = $LASTEXITCODE
  Write-Log ('[scheduled] node exit=' + $code)
} catch {
  Write-Log ('[scheduled] ERROR ' + $_.Exception.Message)
}
exit $code
'@

$Payload = $payloadTemplate.
  Replace('__LOG_FILE__', (Quote-PsLiteral $LogFile)).
  Replace('__NODE_EXE__', (Quote-PsLiteral $NodeExe)).
  Replace('__SYNC_SCRIPT__', (Quote-PsLiteral $SyncScript))
$EncodedPayload = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Payload))

$PowerShellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $PowerShellExe)) { $PowerShellExe = 'powershell.exe' }

$ActionExecute = $PowerShellExe
$ActionArguments = @(
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy', 'Bypass',
  '-WindowStyle', 'Hidden',
  '-EncodedCommand',
  $EncodedPayload
) -join ' '

Write-Info "harness root : $HarnessRoot"
Write-Info "node         : $NodeExe"
Write-Info "task         : $TaskName"
Write-Info "cadence      : every $IntervalHours hour(s)"
Write-Info "log          : $LogFile"

if ($DryRun) {
  Write-Info '[DryRun] No task will be registered. Resolved action:'
  Write-Info "[DryRun]   `"$ActionExecute`""
  $shownArguments = $ActionArguments
  if ($shownArguments.Length -gt 220) { $shownArguments = $shownArguments.Substring(0, 220) + ' ...[base64 payload truncated]' }
  Write-Info "[DryRun]   $shownArguments"
  Write-Info '[DryRun] Payload the task will execute (decoded, full):'
  foreach ($line in ($Payload -split "`r`n")) { Write-Info "[DryRun]   $line" }
  Write-Info "[DryRun] Trigger: once at logon/next minute, repetition every $IntervalHours hour(s), indefinite duration."
  Write-Info '[DryRun] Nothing written to Task Scheduler.'
  exit 0
}

$existing = Get-ExistingTask
if ($existing) { Write-Info "Task already exists; re-registering with -Force." }

$registered = $false
if ($UseCmdlets) {
  try {
    $startAt = (Get-Date).AddMinutes(1)
    $trigger = New-ScheduledTaskTrigger -Once -At $startAt -RepetitionInterval (New-TimeSpan -Hours $IntervalHours)
    try { $trigger.Repetition.Duration = [string]::Empty } catch { }
    $action = New-ScheduledTaskAction -Execute $ActionExecute -Argument $ActionArguments
    $settings = $null
    try {
      $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden
    } catch {
      $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable
    }
    if ($settings) {
      try { $settings.ExecutionTimeLimit = 'PT2H' } catch { }
      try { $settings.MultipleInstances = 'IgnoreNew' } catch { }
      try { $settings.Hidden = $true } catch { }
    }
    $description = "Backs up the live Paseo harness into $HarnessRoot every $IntervalHours hour(s); log: $LogFile"
    if ($settings) {
      Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description $description -Force | Out-Null
    } else {
      Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Description $description -Force | Out-Null
    }
    $registered = $true
  } catch {
    Write-Warn "Register-ScheduledTask failed: $($_.Exception.Message). Falling back to schtasks.exe."
  }
}

if (-not $registered) {
  # schtasks.exe takes one flat command line; keep it quote-free (the payload is
  # base64) so no layer of native quoting has to survive.
  $tr = '"' + $ActionExecute + '" ' + $ActionArguments
  if ($tr.Length -gt 259) {
    Write-Warn "schtasks.exe truncates /TR above 261 characters (this command is $($tr.Length)); use -DryRun and register manually."
  }
  $createArgs = @('/Create', '/F', '/SC', 'HOURLY', '/MO', [string]$IntervalHours, '/TN', $TaskName, '/TR', $tr)
  & schtasks.exe @createArgs | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Write-Err "schtasks.exe /Create failed (exit $LASTEXITCODE)."
    Write-Err 'Register the task manually with:'
    Write-Err "  node `"$SyncScript`" --push"
    exit 1
  }
  $registered = $true
}

Write-Info "Registered task '$TaskName' (every $IntervalHours h)."

if ($RunNow) {
  if ($UseCmdlets) {
    Start-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  } else {
    & schtasks.exe /Run /TN $TaskName | Out-Null
  }
  Write-Info 'Started the task once; tail the log to watch progress.'
}

Write-Info "Verify with: schtasks /Query /TN `"$TaskName`" /V /FO LIST"
Write-Info "Tail log  : Get-Content -LiteralPath `"$LogFile`" -Wait"
exit 0
