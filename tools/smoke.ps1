# Headless smoke test over the Chrome DevTools protocol (no Node/Python needed on the demo PC).
# For each world: open it, wait until it has loaded, read window.worldlabs.state(), collect console
# errors and save a screenshot. Runs in 2D (headless Chrome has no DisplayXR), so it checks loading,
# camera placement and rendering, not weaving.
#
#   pwsh -NoProfile -File tools/smoke.ps1 -Base http://localhost:8811/ -Out .\smoke-out [-Worlds coit,butterfly] [-Extra "&help=0"]
param(
  [string]$Base = 'http://localhost:8811/',
  [string]$Out = (Join-Path $PSScriptRoot '..\smoke-out'),
  [string[]]$Worlds = @(),
  [string]$Extra = '&help=0',
  [string]$Eval = '', # optional JS expression, printed per world after it settles
  [int]$TimeoutSec = 90,
  [int]$SettleSec = 6,
  [int]$Port = 9333,
  [string]$Chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe',
  [switch]$Gpu # use the real GPU (ANGLE D3D11) instead of SwiftShader, for performance checks
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $Out | Out-Null
$prof = Join-Path ([IO.Path]::GetTempPath()) "wl-smoke-$Port"
$proc = Start-Process $Chrome -PassThru -ArgumentList @(
  '--headless=new', $(if ($Gpu) { '--use-angle=d3d11' } else { '--enable-unsafe-swiftshader' }), $(if ($Gpu) { '--ignore-gpu-blocklist' } else { '--use-angle=swiftshader' }), "--remote-debugging-port=$Port",
  "--user-data-dir=$prof", '--window-size=1280,720', '--no-first-run', 'about:blank')

function Get-Target {
  for ($i = 0; $i -lt 150; $i++) {
    try {
      # PowerShell 7 does not unroll a JSON array in the pipeline: enumerate it explicitly.
      $list = Invoke-RestMethod "http://127.0.0.1:$Port/json"
      $t = @($list) | ForEach-Object { $_ } | Where-Object { $_.type -eq 'page' } | Select-Object -First 1
      if ($t) { return $t }
    } catch { }
    Start-Sleep -Milliseconds 200
  }
  throw 'Chrome did not start'
}

$script:id = 0
$script:console = [System.Collections.Generic.List[string]]::new()
$ws = [System.Net.WebSockets.ClientWebSocket]::new()
$ws.Options.KeepAliveInterval = [TimeSpan]::FromSeconds(20)

function Receive-Message {
  $buf = [byte[]]::new(1MB); $ms = [IO.MemoryStream]::new()
  do {
    $seg = [ArraySegment[byte]]::new($buf)
    $r = $ws.ReceiveAsync($seg, [Threading.CancellationToken]::None).GetAwaiter().GetResult()
    $ms.Write($buf, 0, $r.Count)
  } while (-not $r.EndOfMessage)
  [Text.Encoding]::UTF8.GetString($ms.ToArray()) | ConvertFrom-Json -Depth 50
}

function Send-Cdp([string]$method, $params = @{}) {
  $script:id++
  $msg = @{ id = $script:id; method = $method; params = $params } | ConvertTo-Json -Depth 20 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($msg)
  $ws.SendAsync([ArraySegment[byte]]::new($bytes), 'Text', $true, [Threading.CancellationToken]::None).GetAwaiter().GetResult()
  while ($true) {
    $m = Receive-Message
    if ($m.method -eq 'Runtime.consoleAPICalled') {
      $text = ($m.params.args | ForEach-Object { if ($null -ne $_.value) { $_.value } else { $_.description } }) -join ' '
      $script:console.Add("[$($m.params.type)] $text")
    } elseif ($m.method -eq 'Runtime.exceptionThrown') {
      $script:console.Add("[exception] $($m.params.exceptionDetails.exception.description ?? $m.params.exceptionDetails.text)")
    } elseif ($m.id -eq $script:id) { return $m }
  }
}

function Invoke-Js([string]$expr) {
  $r = Send-Cdp 'Runtime.evaluate' @{ expression = $expr; returnByValue = $true; awaitPromise = $true }
  $r.result.result.value
}

try {
  $t = Get-Target
  $ws.ConnectAsync([Uri]$t.webSocketDebuggerUrl, [Threading.CancellationToken]::None).GetAwaiter().GetResult()
  Send-Cdp 'Runtime.enable' | Out-Null
  Send-Cdp 'Page.enable' | Out-Null

  if ($Worlds.Count -eq 0) {
    $Worlds = (Invoke-RestMethod ($Base.TrimEnd('/') + '/worlds.json')).worlds.id
  }
  $results = @()
  foreach ($w in $Worlds) {
    $script:console.Clear()
    $url = if ($w -like 'url=*') { "$Base`?$w$Extra" } else { "$Base`?world=$w$Extra" }
    Send-Cdp 'Page.navigate' @{ url = $url } | Out-Null
    $sw = [Diagnostics.Stopwatch]::StartNew(); $state = $null
    while ($sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
      Start-Sleep -Milliseconds 500
      $state = Invoke-Js 'window.worldlabs ? JSON.stringify(window.worldlabs.state()) : null'
      $loadErr = Invoke-Js "document.getElementById('error')?.textContent || ''"
      if ($loadErr) { break }
      if ($state -and ($state | ConvertFrom-Json).loaded) { break }
    }
    $loadSec = [math]::Round($sw.Elapsed.TotalSeconds, 1)
    Start-Sleep -Seconds $SettleSec # let streaming LoD pages arrive and the sort settle
    $state = Invoke-Js 'JSON.stringify(window.worldlabs.state())'
    $shot = Send-Cdp 'Page.captureScreenshot' @{ format = 'png' }
    $png = Join-Path $Out ("$w.png" -replace '[^\w.-]', '_')
    [IO.File]::WriteAllBytes($png, [Convert]::FromBase64String($shot.result.data))
    $errs = @($script:console | Where-Object { $_ -match '^\[(error|exception)\]' })
    $results += [pscustomobject]@{ world = $w; loadSec = $loadSec; state = $state; error = $loadErr; consoleErrors = $errs.Count; png = $png }
    Write-Host "== $w  load ${loadSec}s  $state"
    if ($Eval) { Write-Host "   eval: $(Invoke-Js $Eval)" }
    if ($loadErr) { Write-Host "   load error: $loadErr" }
    $script:console | ForEach-Object { Write-Host "   $_" }
  }
  $results | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $Out 'smoke.json')
  if ($results | Where-Object { $_.error -or $_.consoleErrors -gt 0 }) { exit 1 }
} finally {
  try { $ws.Dispose() } catch { }
  Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
}
