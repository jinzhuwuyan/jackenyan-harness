<#
.SYNOPSIS
  All-in-one idempotent bootstrapper for the Paseo multi-agent harness.
  Safe to run on a fresh Windows machine or re-run after Paseo upgrades.

.EXAMPLE
  .\bootstrap.ps1 -DryRun
  .\bootstrap.ps1
  .\bootstrap.ps1 -UpdateRegistryPlugins
  .\bootstrap.ps1 -CopyAgentsMdTo "C:\path\to\your\repo"
#>
[CmdletBinding()]
param(
  [string]$PaseoHome = (Join-Path $env:USERPROFILE ".paseo"),
  [string]$Node24Version = "24.22.1",
  [switch]$DryRun,
  [switch]$SkipRuntime,
  [switch]$SkipPlugins,
  [switch]$UpdateRegistryPlugins,
  [string]$CopyAgentsMdTo = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$HarnessRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Step([string]$Message) {
  Write-Host "`n==> $Message" -ForegroundColor Cyan
}

function Write-Info([string]$Message) {
  Write-Host "    $Message"
}

function Write-Warn([string]$Message) {
  Write-Host "    [WARN] $Message" -ForegroundColor Yellow
}

function Get-UserEnvSet([string]$Name) {
  $val = [Environment]::GetEnvironmentVariable($Name, "Process")
  if (-not [string]::IsNullOrWhiteSpace($val)) { return $true }
  $val = [Environment]::GetEnvironmentVariable($Name, "User")
  if (-not [string]::IsNullOrWhiteSpace($val)) { return $true }
  $val = [Environment]::GetEnvironmentVariable($Name, "Machine")
  return (-not [string]::IsNullOrWhiteSpace($val))
}

function Get-NodeMajorVersion([string]$NodePath) {
  try {
    $raw = (& $NodePath -v 2>$null).Trim()
    if ($raw -match '^v(\d+)\.') { return [int]$Matches[1] }
  } catch {}
  return 0
}

function Merge-JsonObject {
  param(
    [Parameter(Mandatory = $true)]$Base,
    [Parameter(Mandatory = $true)]$Overlay
  )
  foreach ($prop in $Overlay.PSObject.Properties) {
    $name = $prop.Name
    $overlayVal = $prop.Value
    $existingProp = $Base.PSObject.Properties[$name]

    if ($null -eq $existingProp) {
      $Base | Add-Member -NotePropertyName $name -NotePropertyValue $overlayVal -Force
      continue
    }

    $baseVal = $existingProp.Value
    if ($name -eq "agentProfiles" -and ($baseVal -is [System.Array]) -and ($overlayVal -is [System.Array])) {
      $merged = New-Object System.Collections.ArrayList
      $overlayById = @{}
      foreach ($item in $overlayVal) {
        if ($null -ne $item.id) { $overlayById[$item.id] = $item }
      }
      $seenIds = @{}
      foreach ($item in $baseVal) {
        if ($null -ne $item.id -and $overlayById.ContainsKey($item.id)) {
          [void]$merged.Add($overlayById[$item.id])
          $seenIds[$item.id] = $true
        } else {
          [void]$merged.Add($item)
        }
      }
      foreach ($item in $overlayVal) {
        if ($null -eq $item.id -or -not $seenIds.ContainsKey($item.id)) {
          [void]$merged.Add($item)
        }
      }
      $Base | Add-Member -NotePropertyName $name -NotePropertyValue @($merged) -Force
    }
    elseif (($baseVal -is [System.Management.Automation.PSCustomObject]) -and ($overlayVal -is [System.Management.Automation.PSCustomObject])) {
      Merge-JsonObject -Base $baseVal -Overlay $overlayVal | Out-Null
    }
    else {
      $Base | Add-Member -NotePropertyName $name -NotePropertyValue $overlayVal -Force
    }
  }
  return $Base
}

function Invoke-Checked {
  param(
    [string]$FilePath,
    [string[]]$Arguments,
    [string]$WorkingDirectory = ""
  )
  $display = "$FilePath $($Arguments -join ' ')"
  if ($DryRun) {
    Write-Info "[DryRun] $display"
    return
  }
  if ($WorkingDirectory) { Push-Location $WorkingDirectory }
  try {
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
      throw "Command failed ($LASTEXITCODE): $display"
    }
  } finally {
    if ($WorkingDirectory) { Pop-Location }
  }
}

# 1. Preflight checks
Write-Step "1/6 Preflight checks (PaseoHome: $PaseoHome)"

$requiredClis = @("paseo", "git", "node", "npm")
$optionalClis = @("cursor-agent", "codebuddy", "agy")
$missingRequired = @()

foreach ($cli in $requiredClis) {
  $cmd = Get-Command $cli -ErrorAction SilentlyContinue
  if ($cmd) {
    Write-Info ("[OK]      {0,-14} -> {1}" -f $cli, $cmd.Source)
  } else {
    Write-Warn ("{0,-14} -> MISSING (required)" -f $cli)
    $missingRequired += $cli
  }
}
foreach ($cli in $optionalClis) {
  $cmd = Get-Command $cli -ErrorAction SilentlyContinue
  if ($cmd) {
    Write-Info ("[OK]      {0,-14} -> {1}" -f $cli, $cmd.Source)
  } else {
    Write-Warn ("{0,-14} -> MISSING (provider CLI; install & login separately)" -f $cli)
  }
}

foreach ($envName in @("QWEN_API_KEY", "MINIMAX_API_KEY")) {
  if (Get-UserEnvSet $envName) {
    Write-Info ("[OK]      env:{0}" -f $envName)
  } else {
    Write-Warn ("env:{0} is not set (required if using this provider)" -f $envName)
  }
}

if (Get-UserEnvSet "MONID_API_KEY") {
  Write-Info ("[OK]      env:{0}" -f "MONID_API_KEY")
} else {
  Write-Warn "env:MONID_API_KEY is not set (optional/recommended for monid Free Social API plugin & Invoke-MonidApi.ps1 / monid-api.mjs, or configurable in Paseo Settings > Plugins > Monid API)"
}

if ($missingRequired.Count -gt 0 -and -not $DryRun) {
  throw "Missing required CLI(s): $($missingRequired -join ', '). Install them and re-run."
}

# 2. Runtime provisioning (Node 24 + managed npm runtimes + Windows .cmd wrappers)
if (-not $SkipRuntime) {
  Write-Step "2/6 Provisioning isolated runtimes under $PaseoHome\runtime"
  $runtimeRoot = Join-Path $PaseoHome "runtime"
  $node24Dir = Join-Path $runtimeRoot "node24"
  $node24Exe = Join-Path $node24Dir "node.exe"
  $sysNodeMajor = Get-NodeMajorVersion "node"

  if (Test-Path $node24Exe) {
    Write-Info "Reusing existing Node 24 runtime: $node24Exe ($(& $node24Exe -v))"
  } elseif ($sysNodeMajor -ge 22) {
    Write-Info "System Node is v$sysNodeMajor (>= 22); wrappers will use system node."
  } else {
    $zipUrl = "https://nodejs.org/dist/v$Node24Version/node-v$Node24Version-win-x64.zip"
    if ($DryRun) {
      Write-Info "[DryRun] Would download $zipUrl into $node24Dir"
    } else {
      Write-Info "System Node is v$sysNodeMajor (< 22). Downloading Node v$Node24Version..."
      [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
      $tmpZip = Join-Path $env:TEMP "paseo-node-$Node24Version.zip"
      $tmpExtract = Join-Path $env:TEMP "paseo-node-$Node24Version-extract"
      if (Test-Path $tmpExtract) { Remove-Item -Recurse -Force $tmpExtract }
      Invoke-WebRequest -Uri $zipUrl -OutFile $tmpZip -UseBasicParsing
      Expand-Archive -Path $tmpZip -DestinationPath $tmpExtract -Force
      $extractedDir = Join-Path $tmpExtract "node-v$Node24Version-win-x64"
      New-Item -ItemType Directory -Force -Path $runtimeRoot | Out-Null
      if (Test-Path $node24Dir) { Remove-Item -Recurse -Force $node24Dir }
      Move-Item -Path $extractedDir -Destination $node24Dir
      Remove-Item -Force $tmpZip -ErrorAction SilentlyContinue
      Remove-Item -Recurse -Force $tmpExtract -ErrorAction SilentlyContinue
      Write-Info "Installed Node 24 runtime at $node24Exe"
    }
  }

  $npmExe = if (Test-Path (Join-Path $node24Dir "npm.cmd")) { Join-Path $node24Dir "npm.cmd" } else { "npm" }

  $runtimes = @(
    @{ Name = "minimax-code"; Entry = "node_modules\@minimax-ai\code\cli.js"; InstallNpm = $true },
    @{ Name = "qwen-code";    Entry = "node_modules\@qwen-code\qwen-code\cli-entry.js"; InstallNpm = $true },
    @{ Name = "pi";           Entry = "node_modules\@earendil-works\pi-coding-agent\dist\bundle\cli.js"; InstallNpm = $true },
    @{ Name = "opencode-cli"; Entry = "node_modules\@opencode\cli\package.json"; InstallNpm = $true },
    @{ Name = "hermes";       Entry = ""; InstallNpm = $false },
    @{ Name = "amp-acp";      Entry = ""; InstallNpm = $false },
    @{ Name = "openclaw";     Entry = ""; InstallNpm = $false }
  )

  foreach ($rt in $runtimes) {
    $srcDir = Join-Path $HarnessRoot ("runtime\" + $rt.Name)
    $dstDir = Join-Path $runtimeRoot $rt.Name
    if (-not (Test-Path $srcDir)) {
      Write-Warn "Runtime source directory missing, skipping: $srcDir"
      continue
    }

    $cmdFiles = @(Get-ChildItem -Path $srcDir -Filter "*.cmd" -File -ErrorAction SilentlyContinue)
    $cmdNames = if ($cmdFiles.Count -gt 0) { ($cmdFiles | ForEach-Object { $_.Name }) -join ", " } else { "none" }
    $srcPkg = Join-Path $srcDir "package.json"
    $hasPkg = Test-Path $srcPkg

    if ($DryRun) {
      if ($rt.InstallNpm) {
        $entryPath = Join-Path $dstDir $rt.Entry
        Write-Info "[DryRun] Sync $($rt.Name) -> $dstDir (wrappers: $cmdNames, package.json: $hasPkg, install if missing: $(-not (Test-Path $entryPath)))"
      } else {
        Write-Info "[DryRun] Sync $($rt.Name) -> $dstDir (wrappers: $cmdNames, package.json: $hasPkg)"
      }
      continue
    }

    New-Item -ItemType Directory -Force -Path $dstDir | Out-Null
    if ($hasPkg) {
      Copy-Item -Force $srcPkg (Join-Path $dstDir "package.json")
    }
    foreach ($cmdFile in $cmdFiles) {
      Copy-Item -Force $cmdFile.FullName (Join-Path $dstDir $cmdFile.Name)
    }

    if ($rt.InstallNpm) {
      $entryPath = Join-Path $dstDir $rt.Entry
      if (-not (Test-Path $entryPath)) {
        Write-Info "Installing npm packages for $($rt.Name)..."
        $oldPath = $env:PATH
        if (Test-Path $node24Exe) {
          $env:PATH = "$node24Dir;$oldPath"
        }
        try {
          Invoke-Checked -FilePath $npmExe -Arguments @("install", "--no-audit", "--no-fund") -WorkingDirectory $dstDir
        } finally {
          $env:PATH = $oldPath
        }
      } else {
        Write-Info "$($rt.Name) already installed; updated wrapper(s) ($cmdNames)."
      }
    } else {
      Write-Info "Synced $($rt.Name) runtime wrapper(s) ($cmdNames)."
    }
  }
} else {
  Write-Step "2/6 Skipping runtime provisioning (-SkipRuntime)"
}

# 3. Deploy local plugins: always-orchestrate, hermes-usage, monid
$localPluginIds = @("always-orchestrate", "hermes-usage", "monid")
$localPluginTopFiles = @(
  "paseo-plugin.json",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "tsconfig.server.json",
  "OVERVIEW.md",
  "index.client.tsx",
  "index.server.ts"
)
$localPluginSubdirs = @("client", "server", "shared", "test")

Write-Step "3/6 Deploying local plugins: $($localPluginIds -join ', ')"
foreach ($id in $localPluginIds) {
  $pluginSrc = Join-Path $HarnessRoot ("plugins\" + $id)
  $pluginDst = Join-Path $PaseoHome ("local-plugins\" + $id)

  if (-not (Test-Path $pluginSrc)) {
    Write-Warn "Local plugin source directory not found, skipping sync: $pluginSrc"
    continue
  }

  $presentSubdirs = @($localPluginSubdirs | Where-Object { Test-Path (Join-Path $pluginSrc $_) })
  $subdirsLabel = if ($presentSubdirs.Count -gt 0) { $presentSubdirs -join ", " } else { "none" }

  if ($DryRun) {
    Write-Info "[DryRun] Sync local plugin '$id': $pluginSrc -> $pluginDst (subdirs: $subdirsLabel), run npm install (if needed) & npm run typecheck"
    continue
  }

  New-Item -ItemType Directory -Force -Path $pluginDst | Out-Null
  foreach ($file in $localPluginTopFiles) {
    $srcFile = Join-Path $pluginSrc $file
    if (Test-Path $srcFile) {
      Copy-Item -Force -Path $srcFile -Destination (Join-Path $pluginDst $file)
    }
  }

  foreach ($subdir in $presentSubdirs) {
    $srcSubdir = Join-Path $pluginSrc $subdir
    $dstSubdir = Join-Path $pluginDst $subdir
    New-Item -ItemType Directory -Force -Path $dstSubdir | Out-Null
    Copy-Item -Recurse -Force -Path (Join-Path $srcSubdir "*") -Destination $dstSubdir
  }

  if (-not (Test-Path (Join-Path $pluginDst "node_modules\@getpaseo\plugin"))) {
    Write-Info "Installing dependencies for $id..."
    Invoke-Checked -FilePath "npm" -Arguments @("install", "--no-audit", "--no-fund") -WorkingDirectory $pluginDst
  }
  Write-Info "Typechecking $id..."
  Invoke-Checked -FilePath "npm" -Arguments @("run", "typecheck") -WorkingDirectory $pluginDst
}

# 3b. Sync portable skills to ~/.agents/skills and ~/.claude/skills
Write-Step "3b/6 Syncing portable skills (~/.agents/skills & ~/.claude/skills)"
$skillsSrcRoot = Join-Path $HarnessRoot "skills"
if (Test-Path $skillsSrcRoot) {
  $skillDirs = @(Get-ChildItem -Path $skillsSrcRoot -Directory)
  $skillTargetRoots = @(
    (Join-Path $env:USERPROFILE ".agents\skills"),
    (Join-Path $env:USERPROFILE ".claude\skills")
  )
  if ($skillDirs.Count -eq 0) {
    Write-Info "No portable skill folders found under $skillsSrcRoot"
  }
  foreach ($skillDir in $skillDirs) {
    $skillId = $skillDir.Name
    foreach ($targetRoot in $skillTargetRoots) {
      $skillDst = Join-Path $targetRoot $skillId
      $managedMarker = Join-Path $skillDst ".paseo-managed-files.json"
      if (Test-Path $managedMarker) {
        Write-Warn "Skipping portable skill '$skillId' at $skillDst (contains .paseo-managed-files.json; official Paseo-managed skill protected)"
        continue
      }
      if ($DryRun) {
        Write-Info "[DryRun] Sync portable skill '$skillId' -> $skillDst"
      } else {
        New-Item -ItemType Directory -Force -Path $skillDst | Out-Null
        Copy-Item -Recurse -Force -Path (Join-Path $skillDir.FullName "*") -Destination $skillDst
        Write-Info "Synced portable skill '$skillId' -> $skillDst"
      }
    }
  }
} else {
  Write-Info "No skills directory found at $skillsSrcRoot; skipping portable skills sync."
}

# 4. Safe deep-merge into ~/.paseo/config.json
Write-Step "4/6 Merging config.template.json into $PaseoHome\config.json"
$configPath = Join-Path $PaseoHome "config.json"
$templatePath = Join-Path $HarnessRoot "config.template.json"
$escapedHome = $PaseoHome.Replace("\", "\\")
$overlayRaw = [System.IO.File]::ReadAllText($templatePath, $Utf8NoBom).Replace("{{PASEO_HOME}}", $escapedHome)
$overlayObj = $overlayRaw | ConvertFrom-Json

if ($DryRun) {
  Write-Info "[DryRun] Would backup $configPath (if present) and deep-merge managed keys (pluginsEnabled, daemon.mcp/tools/agentProfiles, agents.providers)."
} else {
  New-Item -ItemType Directory -Force -Path $PaseoHome | Out-Null
  if (Test-Path $configPath) {
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $backupPath = "$configPath.bak.$stamp"
    Copy-Item -Force $configPath $backupPath
    Write-Info "Backed up existing config to $backupPath"
    $baseRaw = [System.IO.File]::ReadAllText($configPath, $Utf8NoBom)
    $baseObj = $baseRaw | ConvertFrom-Json
  } else {
    $baseObj = [PSCustomObject]@{ version = 1 }
  }
  $mergedObj = Merge-JsonObject -Base $baseObj -Overlay $overlayObj
  $mergedJson = ($mergedObj | ConvertTo-Json -Depth 20) + "`n"
  [System.IO.File]::WriteAllText($configPath, $mergedJson, $Utf8NoBom)
  Write-Info "Updated $configPath (preserved machine-local keys such as relay, cors, hosts, and existing plugins)."
}

# 5. Reload daemon config & install/reload plugins
if (-not $SkipPlugins) {
  Write-Step "5/6 Reloading Paseo config and aligning plugins"
  if ($DryRun) {
    Write-Info "[DryRun] paseo reload --json"
    Write-Info "[DryRun] Ensure registry plugins installed: orchestrator, agent-observatory, project-memory"
    foreach ($id in $localPluginIds) {
      $pluginSrc = Join-Path $HarnessRoot ("plugins\" + $id)
      $pluginDst = Join-Path $PaseoHome ("local-plugins\" + $id)
      if ((Test-Path $pluginDst) -or (Test-Path $pluginSrc)) {
        Write-Info "[DryRun] Install or reload local plugin '$id' ($pluginDst)"
      } else {
        Write-Warn "[DryRun] Local plugin '$id' not present at $pluginSrc or $pluginDst; would skip install/reload"
      }
    }
  } else {
    Invoke-Checked -FilePath "paseo" -Arguments @("reload", "--json")

    $lsLines = @(& paseo plugin ls 2>$null)
    $installed = @{}
    foreach ($line in $lsLines) {
      if ($line -match '^([a-z0-9][a-z0-9-]*)\s+(running|stopped|disabled|failed|loading)\s+') {
        $installed[$Matches[1]] = $Matches[2]
      }
    }

    $managedPlugins = @(
      @{ Id = "orchestrator";      Source = "matteoeleouet/orchestrator" },
      @{ Id = "agent-observatory"; Source = "zhjiang22/agent-observatory" },
      @{ Id = "project-memory";    Source = "github:wlecki/paseo-project-memory" }
    )

    foreach ($p in $managedPlugins) {
      if (-not $installed.ContainsKey($p.Id)) {
        Write-Info "Installing plugin $($p.Id) from $($p.Source)..."
        Invoke-Checked -FilePath "paseo" -Arguments @("plugin", "install", $p.Source)
      } elseif ($UpdateRegistryPlugins) {
        Write-Info "Updating plugin $($p.Id)..."
        Invoke-Checked -FilePath "paseo" -Arguments @("plugin", "update", $p.Id)
      } else {
        Write-Info "Plugin $($p.Id) already installed (status: $($installed[$p.Id])); leaving untouched."
      }
    }

    foreach ($id in $localPluginIds) {
      $pluginDst = Join-Path $PaseoHome ("local-plugins\" + $id)
      if (-not (Test-Path $pluginDst)) {
        Write-Warn "Local plugin directory missing, skipping install/reload: $pluginDst"
        continue
      }
      if ($installed.ContainsKey($id)) {
        Write-Info "Reloading local plugin $id..."
        Invoke-Checked -FilePath "paseo" -Arguments @("plugin", "reload", $id)
      } else {
        Write-Info "Installing local plugin $id..."
        Invoke-Checked -FilePath "paseo" -Arguments @("plugin", "install", $pluginDst)
      }
    }
  }
} else {
  Write-Step "5/6 Skipping plugin install/reload (-SkipPlugins)"
}

# Optional: copy AGENTS.template.md into a target repository
if (-not [string]::IsNullOrWhiteSpace($CopyAgentsMdTo)) {
  $agentsTarget = Join-Path $CopyAgentsMdTo "AGENTS.md"
  if ($DryRun) {
    Write-Info "[DryRun] Copy AGENTS.template.md -> $agentsTarget"
  } else {
    New-Item -ItemType Directory -Force -Path $CopyAgentsMdTo | Out-Null
    Copy-Item -Force (Join-Path $HarnessRoot "AGENTS.template.md") $agentsTarget
    Write-Info "Copied AGENTS.md to $agentsTarget"
  }
}

# 6. Verification
Write-Step "6/6 Verification"
if ($DryRun) {
  Write-Info "[DryRun] Complete. Re-run without -DryRun to apply changes."
} elseif (-not $SkipPlugins) {
  & paseo plugin ls
}
Write-Host "`nDone. Your Paseo harness is aligned." -ForegroundColor Green
