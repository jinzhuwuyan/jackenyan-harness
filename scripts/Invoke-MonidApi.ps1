<#
.SYNOPSIS
  Standalone PowerShell CLI client for the Monid HTTP API (https://api.monid.ai).

.DESCRIPTION
  Supports discover, inspect, run (with automatic HTTP 202 async polling and
  inspect-guided input mapping), whoami, and balance queries.
  Reads MONID_API_KEY from Process -> User -> Machine environment variables
  without ever echoing the secret. Compatible with Windows PowerShell 5.1 and PowerShell 7+.

.PARAMETER Action
  API operation to perform: discover, inspect, run, whoami, or balance.

.PARAMETER Query
  Natural-language search query (required when -Action is 'discover').

.PARAMETER Provider
  Provider slug, e.g. 'sft' for Free Social API tools (required for 'inspect' and 'run').

.PARAMETER Endpoint
  Endpoint path, e.g. '/free/reddit/search' (required for 'inspect' and 'run').

.PARAMETER InputJson
  JSON input object for -Action run (defaults to '{}').
  Accepts either composite OpenAPI input ('{"queryParams":{...}}' / '{"body":{...}}' / '{"pathParams":{...}}')
  or a flat parameter object ('{"query":"claude code"}'), which is automatically placed into
  queryParams, pathParams, or body according to POST /v1/inspect.

.PARAMETER PollTimeoutSec
  Maximum seconds to poll GET /v1/runs/:runId when POST /v1/run returns HTTP 202 (default: 60).

.PARAMETER BaseUrl
  Monid API base URL (default: 'https://api.monid.ai').

.PARAMETER Limit
  Maximum results to request on -Action discover (default: 10).

.PARAMETER FreeOnly
  Filter -Action discover to tags=['free'] and lock -Action run with maxCost=0 ($0.00 only).

.EXAMPLE
  .\Invoke-MonidApi.ps1 -Action whoami

.EXAMPLE
  .\Invoke-MonidApi.ps1 -Action balance

.EXAMPLE
  .\Invoke-MonidApi.ps1 -Action discover -Query "tiktok video transcript" -FreeOnly

.EXAMPLE
  .\Invoke-MonidApi.ps1 -Action inspect -Provider sft -Endpoint "/free/reddit/search"

.EXAMPLE
  .\Invoke-MonidApi.ps1 -Action run -Provider sft -Endpoint "/free/reddit/search" -FreeOnly -InputJson '{"query":"claude code"}'
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("discover", "inspect", "run", "whoami", "balance")]
  [string]$Action,

  [string]$Query = "",

  [string]$Provider = "",

  [string]$Endpoint = "",

  [string]$InputJson = "{}",

  [ValidateRange(1, 3600)]
  [int]$PollTimeoutSec = 60,

  [string]$BaseUrl = "https://api.monid.ai",

  [ValidateRange(1, 200)]
  [int]$Limit = 10,

  [switch]$FreeOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Get-MonidApiKey {
  foreach ($scope in @("Process", "User", "Machine")) {
    $val = [Environment]::GetEnvironmentVariable("MONID_API_KEY", $scope)
    if (-not [string]::IsNullOrWhiteSpace($val)) {
      return $val.Trim()
    }
  }
  throw "MONID_API_KEY is not set in Process, User, or Machine environment variables. Create a free key at https://app.monid.ai/access/api-keys and set it via: [Environment]::SetEnvironmentVariable('MONID_API_KEY', 'monid_live_...', 'User')"
}

function Invoke-MonidHttp {
  param(
    [Parameter(Mandatory = $true)][ValidateSet("GET", "POST")][string]$Method,
    [Parameter(Mandatory = $true)][string]$Uri,
    [Parameter(Mandatory = $true)][string]$ApiKey,
    [string]$BodyJson = "",
    [switch]$AllowNon2xxJson
  )

  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $headers = @{
    "Authorization" = "Bearer $ApiKey"
    "Accept"        = "application/json"
  }

  try {
    if ($Method -eq "POST") {
      $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($BodyJson)
      $resp = Invoke-WebRequest -Uri $Uri -Method POST -Headers $headers -ContentType "application/json; charset=utf-8" -Body $bodyBytes -UseBasicParsing
    } else {
      $resp = Invoke-WebRequest -Uri $Uri -Method GET -Headers $headers -UseBasicParsing
    }

    $statusCode = [int]$resp.StatusCode
    $rawText = ""
    if ($null -ne $resp.RawContentStream -and $resp.RawContentStream.Length -gt 0) {
      $resp.RawContentStream.Position = 0
      $reader = New-Object System.IO.StreamReader($resp.RawContentStream, [System.Text.Encoding]::UTF8, $true)
      $rawText = $reader.ReadToEnd()
    } elseif ($null -ne $resp.Content) {
      $rawText = [string]$resp.Content
    }

    $parsed = if (-not [string]::IsNullOrWhiteSpace($rawText)) { $rawText | ConvertFrom-Json } else { $null }
    return [PSCustomObject]@{
      StatusCode = $statusCode
      Data       = $parsed
    }
  } catch {
    $statusCode = 0
    $errBody = ""
    $ex = $_.Exception

    if ($null -ne $ex.PSObject.Properties["Response"] -and $null -ne $ex.Response) {
      try { $statusCode = [int]$ex.Response.StatusCode } catch {}
    }

    if ($null -ne $_.ErrorDetails -and -not [string]::IsNullOrWhiteSpace($_.ErrorDetails.Message)) {
      $errBody = $_.ErrorDetails.Message
    } elseif ($null -ne $ex.PSObject.Properties["Response"] -and $null -ne $ex.Response) {
      try {
        $stream = $ex.Response.GetResponseStream()
        if ($null -ne $stream) {
          $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8, $true)
          $errBody = $reader.ReadToEnd()
        }
      } catch {}
    }

    if ($AllowNon2xxJson -and -not [string]::IsNullOrWhiteSpace($errBody)) {
      $parsedErr = $null
      try { $parsedErr = $errBody | ConvertFrom-Json } catch {}
      if ($null -ne $parsedErr -and $null -ne $parsedErr.PSObject.Properties["runId"]) {
        return [PSCustomObject]@{
          StatusCode = $statusCode
          Data       = $parsedErr
        }
      }
    }

    $detail = if (-not [string]::IsNullOrWhiteSpace($errBody)) { $errBody } else { $ex.Message }
    throw "Monid API HTTP $statusCode error on $Method ${Uri}: $detail"
  }
}

function Resolve-RunInput {
  param(
    [Parameter(Mandatory = $true)][string]$RawInputJson,
    [Parameter(Mandatory = $true)][string]$NormalizedBaseUrl,
    [Parameter(Mandatory = $true)][string]$ApiKey,
    [Parameter(Mandatory = $true)][string]$ProviderSlug,
    [Parameter(Mandatory = $true)][string]$EndpointPath
  )

  try {
    $parsed = $RawInputJson | ConvertFrom-Json
  } catch {
    throw "Invalid JSON passed to -InputJson: $($_.Exception.Message)"
  }

  if ($null -eq $parsed) {
    return [PSCustomObject]@{}
  }

  $propNames = @($parsed.PSObject.Properties | ForEach-Object { $_.Name })
  if ($propNames.Count -eq 0) {
    return [PSCustomObject]@{}
  }

  $compositeKeys = @("body", "queryParams", "pathParams")
  $nonComposite = @($propNames | Where-Object { $compositeKeys -notcontains $_ })
  if ($nonComposite.Count -eq 0) {
    return $parsed
  }

  # Inspect endpoint (free) to map flat parameters into queryParams, pathParams, or body
  $inspectReqJson = (@{
    provider = $ProviderSlug
    endpoint = $EndpointPath
  } | ConvertTo-Json -Depth 5 -Compress)

  $inspectResp = Invoke-MonidHttp -Method POST -Uri "$NormalizedBaseUrl/v1/inspect" -ApiKey $ApiKey -BodyJson $inspectReqJson
  $schemaInput = if ($null -ne $inspectResp.Data -and $null -ne $inspectResp.Data.PSObject.Properties["input"]) {
    $inspectResp.Data.input
  } else {
    $null
  }

  if ($null -ne $schemaInput) {
    $hasBody = ($null -ne $schemaInput.PSObject.Properties["body"] -and $null -ne $schemaInput.body)
    $hasQuery = ($null -ne $schemaInput.PSObject.Properties["queryParams"] -and $null -ne $schemaInput.queryParams)
    $hasPath = ($null -ne $schemaInput.PSObject.Properties["pathParams"] -and $null -ne $schemaInput.pathParams)

    if ($hasQuery -and -not $hasBody) {
      return [PSCustomObject]@{ queryParams = $parsed }
    }
    if ($hasPath -and -not $hasBody -and -not $hasQuery) {
      return [PSCustomObject]@{ pathParams = $parsed }
    }
  }

  return [PSCustomObject]@{ body = $parsed }
}

$apiKey = Get-MonidApiKey
$cleanBaseUrl = $BaseUrl.TrimEnd("/")

switch ($Action) {
  "whoami" {
    $res = Invoke-MonidHttp -Method GET -Uri "$cleanBaseUrl/v1/auth/whoami" -ApiKey $apiKey
    Write-Output ($res.Data | ConvertTo-Json -Depth 20)
  }

  "balance" {
    $res = Invoke-MonidHttp -Method GET -Uri "$cleanBaseUrl/v1/wallet/balance" -ApiKey $apiKey
    Write-Output ($res.Data | ConvertTo-Json -Depth 20)
  }

  "discover" {
    if ([string]::IsNullOrWhiteSpace($Query)) {
      throw "-Query is required when -Action is 'discover'."
    }
    $payload = @{
      query = $Query
      limit = $Limit
    }
    if ($FreeOnly) {
      $payload["tags"] = @("free")
    }
    $bodyJson = $payload | ConvertTo-Json -Depth 10 -Compress
    $res = Invoke-MonidHttp -Method POST -Uri "$cleanBaseUrl/v1/discover" -ApiKey $apiKey -BodyJson $bodyJson
    Write-Output ($res.Data | ConvertTo-Json -Depth 20)
  }

  "inspect" {
    if ([string]::IsNullOrWhiteSpace($Provider) -or [string]::IsNullOrWhiteSpace($Endpoint)) {
      throw "Both -Provider and -Endpoint are required when -Action is 'inspect'."
    }
    $bodyJson = (@{
      provider = $Provider
      endpoint = $Endpoint
    } | ConvertTo-Json -Depth 10 -Compress)
    $res = Invoke-MonidHttp -Method POST -Uri "$cleanBaseUrl/v1/inspect" -ApiKey $apiKey -BodyJson $bodyJson
    Write-Output ($res.Data | ConvertTo-Json -Depth 20)
  }

  "run" {
    if ([string]::IsNullOrWhiteSpace($Provider) -or [string]::IsNullOrWhiteSpace($Endpoint)) {
      throw "Both -Provider and -Endpoint are required when -Action is 'run'."
    }
    $resolvedInput = Resolve-RunInput `
      -RawInputJson $InputJson `
      -NormalizedBaseUrl $cleanBaseUrl `
      -ApiKey $apiKey `
      -ProviderSlug $Provider `
      -EndpointPath $Endpoint

    $runPayload = [ordered]@{
      provider = $Provider
      endpoint = $Endpoint
      input    = $resolvedInput
    }
    if ($FreeOnly) {
      $runPayload["maxCost"] = 0
    }

    $bodyJson = $runPayload | ConvertTo-Json -Depth 20 -Compress
    $res = Invoke-MonidHttp -Method POST -Uri "$cleanBaseUrl/v1/run" -ApiKey $apiKey -BodyJson $bodyJson -AllowNon2xxJson
    $runData = $res.Data

    $terminalStatuses = @("COMPLETED", "FAILED", "BLOCKED", "STOPPED", "TIMED_OUT")
    if ($res.StatusCode -eq 202 -or ($null -ne $runData -and $null -ne $runData.PSObject.Properties["status"] -and ($terminalStatuses -notcontains [string]$runData.status))) {
      $runId = [string]$runData.runId
      if ([string]::IsNullOrWhiteSpace($runId)) {
        throw "Monid returned async HTTP $($res.StatusCode) without a runId."
      }
      $deadline = (Get-Date).AddSeconds($PollTimeoutSec)
      while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 2
        $pollRes = Invoke-MonidHttp -Method GET -Uri "$cleanBaseUrl/v1/runs/$runId" -ApiKey $apiKey
        $runData = $pollRes.Data
        if ($null -ne $runData -and $null -ne $runData.PSObject.Properties["status"] -and ($terminalStatuses -contains [string]$runData.status)) {
          break
        }
      }
      if ($null -eq $runData -or ($terminalStatuses -notcontains [string]$runData.status)) {
        $lastStatus = if ($null -ne $runData -and $null -ne $runData.PSObject.Properties["status"]) { [string]$runData.status } else { "UNKNOWN" }
        throw "Polling timed out after ${PollTimeoutSec}s for runId=$runId (last status: $lastStatus). Resume polling via GET $cleanBaseUrl/v1/runs/$runId"
      }
    }

    Write-Output ($runData | ConvertTo-Json -Depth 20)
  }
}
