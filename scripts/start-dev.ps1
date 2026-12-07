# Amazon Monitor - reliable local start (API + Web + Worker)
# Called by start.bat. Can also be run directly:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-dev.ps1

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $Root

function Write-Step($msg) { Write-Host $msg }
function Write-Ok($msg)   { Write-Host "[OK]  $msg" -ForegroundColor Green }
function Write-Info($msg) { Write-Host "[..] $msg" -ForegroundColor Cyan }
function Write-Err($msg)  { Write-Host "[ERROR] $msg" -ForegroundColor Red }
function Write-Warn($msg) { Write-Host "[WARN] $msg" -ForegroundColor Yellow }
function Write-Kill($msg) { Write-Host "[KILL] $msg" -ForegroundColor Yellow }

Write-Host "============================================"
Write-Host "  Amazon Monitor - Start"
Write-Host "============================================"
Write-Host ""

# ---- Node version ----
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Err "Node.js not found. Install >= 22.12.0 from https://nodejs.org/"
  exit 1
}
$verRaw = (& node -v).Trim().TrimStart("v")
$parts = $verRaw.Split(".")
$major = [int]$parts[0]
$minor = if ($parts.Length -gt 1) { [int]$parts[1] } else { 0 }
Write-Ok "Node.js v$major.$minor.x"
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 12)) {
  Write-Err "Node.js >= 22.12.0 required, found v$major.$minor.x"
  exit 1
}

# ---- deps ----
if (-not (Test-Path (Join-Path $Root "node_modules"))) {
  Write-Info "npm install..."
  & npm install
  if ($LASTEXITCODE -ne 0) { Write-Err "npm install failed"; exit 1 }
}

# ---- shared package ----
Write-Info "Building shared package..."
& npm run build:shared
if ($LASTEXITCODE -ne 0) { Write-Err "build:shared failed"; exit 1 }
Write-Ok "shared ready"

# ---- log dir ----
$logDir = Join-Path $Root ".logs"
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
$ts = Get-Date -Format "yyyyMMdd-HHmmss"
$apiLog    = Join-Path $logDir "api-dev-$ts.log"
$apiErr    = Join-Path $logDir "api-dev-$ts.err.log"
$webLog    = Join-Path $logDir "web-dev-$ts.log"
$webErr    = Join-Path $logDir "web-dev-$ts.err.log"
$workerLog = Join-Path $logDir "worker-$ts.log"
$workerErr = Join-Path $logDir "worker-$ts.err.log"

# Get-NetTCPConnection goes through the MSFT_NetTCPConnection CIM provider, which
# can block indefinitely on some machines (a stalled provider makes a "45s" wait
# hang forever). netstat is a plain native call and always returns.
function Get-TcpListenerPids([int]$Port) {
  $pids = @()
  $lines = @()
  try { $lines = @(& netstat.exe -ano -p tcp 2>$null) } catch { return $pids }
  foreach ($line in $lines) {
    $text = ($line -replace '\s+', ' ').Trim()
    if (-not $text) { continue }
    $parts = $text.Split(' ')
    if ($parts.Length -lt 5) { continue }
    if ($parts[0] -ne "TCP") { continue }
    if ($parts[3] -ne "LISTENING") { continue }
    if (-not $parts[1].EndsWith(":$Port")) { continue }
    $parsed = 0
    if ([int]::TryParse($parts[4], [ref]$parsed)) { $pids += $parsed }
  }
  return $pids
}

function Stop-PortListeners([int]$Port) {
  $pids = @(Get-TcpListenerPids $Port)
  if ($pids.Count -eq 0) {
    Write-Ok "port $Port free"
    return
  }
  foreach ($procId in $pids) {
    Write-Kill "port $Port <- PID $procId"
    try { Stop-Process -Id $procId -Force -ErrorAction Stop } catch {}
  }
}

function Stop-RepoNodeProcesses {
  # Match the wrappers too: npm/tsx respawn children with cwd-relative arguments
  # ("... tsx\dist\cli.mjs" watch src/index.ts), so matching only the absolute
  # apps/api/src/... path misses them and a stale API keeps port 4000.
  $patterns = @(
    "apps\api\src\index.ts",
    "apps/api/src/index.ts",
    "apps\api\src\worker.ts",
    "apps/api/src/worker.ts",
    "apps\web\node_modules\vite",
    "apps/web/node_modules/vite",
    "tsx\dist\cli.mjs",
    "tsx\dist\preflight.cjs",
    "vite\bin\vite.js",
    "npm-run-all",
    "dev:api",
    "dev:web",
    "tsx watch"
  )
  $rootEsc = [regex]::Escape($Root)
  $count = 0
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object {
    $cmd = $_.CommandLine
    if (-not $cmd) { return }
    if ($cmd -notmatch $rootEsc) { return }
    foreach ($p in $patterns) {
      if ($cmd -like "*$p*") {
        try {
          Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop
          Write-Kill "PID $($_.ProcessId) :: $p"
          $count++
        } catch {}
        break
      }
    }
  }
  if ($count -eq 0) { Write-Ok "no leftover amazon-monitor node processes" }
  else { Write-Info "swept $count leftover process(es)" }
}

function Wait-Port([int]$Port, [int]$Seconds = 45) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-TcpPort "127.0.0.1" $Port 800) { return $true }
    Start-Sleep -Milliseconds 500
  }
  return (Test-TcpPort "127.0.0.1" $Port 800)
}

function Wait-PortFree([int]$Port, [int]$Seconds = 10) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (-not (Test-TcpPort "127.0.0.1" $Port 400)) { return $true }
    Start-Sleep -Milliseconds 400
  }
  return (-not (Test-TcpPort "127.0.0.1" $Port 400))
}

function Get-ListenerOwner([int]$Port) {
  $pids = @(Get-TcpListenerPids $Port)
  if ($pids.Count -eq 0) { return $null }
  return Get-Process -Id $pids[0] -ErrorAction SilentlyContinue
}

# "Port answers" is not the same as "our instance answers": a leftover process
# from a previous run keeps the port and the freshly spawned API dies with
# EADDRINUSE while start.bat still reports success. Check the listener's age.
function Confirm-FreshListener([int]$Port, [string]$Label) {
  $owner = Get-ListenerOwner $Port
  if (-not $owner) { return $true }
  $stale = $false
  try { $stale = $owner.StartTime -lt $script:StartStamp.AddSeconds(-3) } catch { return $true }
  if ($stale) {
    Write-Err "port $Port is still served by a stale process (PID $($owner.Id), started $($owner.StartTime.ToString('HH:mm:ss')))"
    Write-Host "        the new $Label instance could not bind - run stop.bat, then start again"
    return $false
  }
  Write-Ok "$Label process PID $($owner.Id)"
  return $true
}

function Show-Tail([string]$Path, [int]$Lines = 30) {
  if (-not (Test-Path $Path)) {
    Write-Host "         (no log yet: $Path)"
    return
  }
  Write-Host "---- last lines of $Path ----"
  Get-Content -LiteralPath $Path -Tail $Lines -ErrorAction SilentlyContinue
  Write-Host "---- end ----"
}

function Start-Logged([string]$Title, [string]$NpmScript, [string]$OutLog, [string]$ErrLog) {
  # Use cmd so npm.cmd resolution works the same as interactive shell.
  # Redirect stdout/stderr into dated log files so Hidden windows are still debuggable.
  $arg = "/c npm run $NpmScript 1>> `"$OutLog`" 2>> `"$ErrLog`""
  Start-Process -FilePath "cmd.exe" -WorkingDirectory $Root -WindowStyle Hidden -ArgumentList $arg | Out-Null
  Write-Host "[START] $Title"
  Write-Host "        log: $OutLog"
}

# ---- PostgreSQL readiness ----
# API / Worker / collect CLI all require PostgreSQL. On this class of dev box the
# database lives inside WSL (or a native service), which is NOT running after a
# fresh boot - the API then dies with ECONNREFUSED and users only see a generic
# "API did not open port 4000 within 45s". Probe the port first, start a local
# database when we can, and fail fast with an actionable message otherwise.

function Read-DotEnv {
  $values = @{}
  $envPath = Join-Path $Root ".env"
  if (-not (Test-Path -LiteralPath $envPath)) { return $values }
  foreach ($line in @(Get-Content -LiteralPath $envPath -ErrorAction SilentlyContinue)) {
    $text = $line.Trim()
    if (-not $text -or $text.StartsWith("#")) { continue }
    $sep = $text.IndexOf("=")
    if ($sep -lt 1) { continue }
    $key = $text.Substring(0, $sep).Trim()
    $value = $text.Substring($sep + 1).Trim()
    if ($value.Length -ge 2) {
      $head = $value.Substring(0, 1)
      $tail = $value.Substring($value.Length - 1, 1)
      if (($head -eq '"' -and $tail -eq '"') -or ($head -eq "'" -and $tail -eq "'")) {
        $value = $value.Substring(1, $value.Length - 2)
      }
    }
    if ($key -and -not $values.ContainsKey($key)) { $values[$key] = $value }
  }
  return $values
}

$DotEnv = Read-DotEnv
$script:WslDatabaseStarted = $false
$script:KeepAliveStarted = $false
$script:LastDbProbeError = ""

function Get-Setting([string]$Name, [string]$DefaultValue = "") {
  $fromProcess = [Environment]::GetEnvironmentVariable($Name)
  if ($fromProcess) { return $fromProcess }
  if ($script:DotEnv -and $script:DotEnv.ContainsKey($Name)) {
    $fromFile = [string]$script:DotEnv[$Name]
    if ($fromFile) { return $fromFile }
  }
  return $DefaultValue
}

function Resolve-DbTarget {
  $url = Get-Setting "DATABASE_URL" ""
  if ($url) {
    $parsed = $null
    if ([System.Uri]::TryCreate($url, [System.UriKind]::Absolute, [ref]$parsed)) {
      $urlPort = 5432
      if ($parsed.Port -gt 0) { $urlPort = $parsed.Port }
      return @{ Host = $parsed.Host; Port = $urlPort }
    }
  }
  $dbHost = Get-Setting "PGHOST" "127.0.0.1"
  $dbPort = 5432
  $parsedPort = 0
  if ([int]::TryParse((Get-Setting "PGPORT" "5432"), [ref]$parsedPort) -and $parsedPort -gt 0) {
    $dbPort = $parsedPort
  }
  return @{ Host = $dbHost; Port = $dbPort }
}

function Test-TcpPort([string]$TargetHost, [int]$TargetPort, [int]$TimeoutMs = 1000) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $async = $client.BeginConnect($TargetHost, $TargetPort, $null, $null)
    if (-not $async.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) { return $false }
    $client.EndConnect($async)
    return $true
  } catch {
    return $false
  } finally {
    try { $client.Close() } catch {}
  }
}

function Wait-TcpPort([string]$TargetHost, [int]$TargetPort, [int]$Seconds = 45) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-TcpPort $TargetHost $TargetPort 800) { return $true }
    Start-Sleep -Milliseconds 700
  }
  return (Test-TcpPort $TargetHost $TargetPort 800)
}

function Is-LocalDbHost([string]$TargetHost) {
  if (-not $TargetHost) { return $true }
  $normalized = $TargetHost.Trim().ToLowerInvariant().TrimStart("[").TrimEnd("]")
  return ($normalized -eq "127.0.0.1" -or $normalized -eq "localhost" -or $normalized -eq "::1" -or $normalized -eq "0.0.0.0")
}

# The API reads DATABASE_URL / PG* from .env, so the probe must see the same
# values. Only fill gaps: real process environment always wins, like loadEnv().
function Import-DbEnvironment {
  foreach ($key in @("DATABASE_URL", "PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD", "PGPASSFILE", "PGSSLMODE")) {
    if ([Environment]::GetEnvironmentVariable($key)) { continue }
    $value = Get-Setting $key ""
    if ($value) { [Environment]::SetEnvironmentVariable($key, $value, "Process") }
  }
}

function Test-DatabaseHandshake {
  $probe = Join-Path $Root "scripts\check-postgres.mjs"
  if (-not (Test-Path -LiteralPath $probe)) { return $true }
  if (-not (Test-Path -LiteralPath (Join-Path $Root "node_modules\pg\package.json"))) { return $true }
  $previousEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $output = & node $probe 2>&1
    $code = $LASTEXITCODE
  } catch {
    $output = @($_.Exception.Message)
    $code = 1
  } finally {
    $ErrorActionPreference = $previousEap
  }
  $script:LastDbProbeError = ((@($output) | Where-Object { $_ }) -join " ").Trim()
  return ($code -eq 0)
}

# Retry a slow-but-alive server (WSL just booted, PostgreSQL still finishing
# recovery) but fail fast on credentials/config errors.
function Wait-DatabaseHandshake([int]$Seconds = 40) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-DatabaseHandshake) { return $true }
    if ($script:LastDbProbeError -match "password authentication failed|does not exist|no pgpass|SASL") { return $false }
    Start-Sleep -Seconds 2
  }
  return (Test-DatabaseHandshake)
}

function Get-WslDistros {
  $names = @()
  $base = "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Lxss"
  if (-not (Test-Path $base)) { return $names }
  foreach ($key in @(Get-ChildItem $base -ErrorAction SilentlyContinue)) {
    $props = Get-ItemProperty -Path $key.PSPath -ErrorAction SilentlyContinue
    if ($props -and $props.DistributionName) { $names += [string]$props.DistributionName }
  }
  return $names
}

# Who owns the local listener? WSL2 publishes forwarded ports through a wslrelay
# process, so the owning process tells us whether PostgreSQL lives inside WSL.
function Get-LocalDbListenerKind([int]$Port) {
  $pids = @(Get-TcpListenerPids $Port)
  if ($pids.Count -eq 0) { return "none" }
  $proc = Get-Process -Id $pids[0] -ErrorAction SilentlyContinue
  if (-not $proc) { return "other" }
  if ($proc.ProcessName -match "^(postgres|pg_ctl)") { return "native" }
  if ($proc.ProcessName -match "^wsl") { return "wsl" }
  return "other"
}

function Get-WslKeepAliveProcesses {
  $found = @()
  try {
    $found = @(Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" -ErrorAction SilentlyContinue | Where-Object {
      $_.CommandLine -and $_.CommandLine -like "*-- sleep 2147483647*"
    })
  } catch {}
  return $found
}

# WSL shuts the whole distro down about a minute after the last wsl.exe client
# exits ("System Power Off" in its journal). A WSL-hosted PostgreSQL dies with
# it, and the API/Worker connections never recover, so an idle background client
# pins the VM for as long as the app runs. stop-dev.ps1 removes it again.
#
# Start-Process is the primary path (verified to survive the batch window
# closing). WMI creation is only a fallback: when the WMI provider is unhealthy
# it still reports a PID but the process dies immediately, so every launch is
# verified with pgrep before we trust it.
function Start-WslKeepAlive([string]$Distro) {
  $existing = @(Get-WslKeepAliveProcesses)
  if ($existing.Count -gt 0) {
    Write-Ok "WSL keep-alive already running (PID $($existing[0].ProcessId))"
    $script:KeepAliveStarted = $true
    return $true
  }
  if (-not $Distro) { $Distro = @(Get-WslDistros) | Select-Object -First 1 }
  if (-not $Distro) { return $false }

  $arguments = @("-d", $Distro, "-u", "root", "--", "sleep", "2147483647")
  for ($attempt = 1; $attempt -le 2; $attempt++) {
    $keepAlivePid = 0
    try {
      $process = Start-Process -FilePath "wsl.exe" -ArgumentList $arguments `
        -WindowStyle Hidden -PassThru
      $keepAlivePid = $process.Id
    } catch {
      Write-Warn "cannot start WSL keep-alive: $($_.Exception.Message)"
    }
    if ($keepAlivePid -gt 0) {
      if (Wait-WslKeepAlive $Distro) {
        Write-Ok "WSL keep-alive started (PID $keepAlivePid) - PostgreSQL stays up while the app runs"
        $script:KeepAliveStarted = $true
        return $true
      }
      try { Stop-Process -Id $keepAlivePid -Force -ErrorAction SilentlyContinue } catch {}
      Write-Warn "WSL keep-alive exited right after launch (attempt $attempt)"
    }
  }

  # Fallback: detached WMI creation, still verified before we trust it.
  $wslPath = Join-Path $env:SystemRoot "System32\wsl.exe"
  if (-not (Test-Path -LiteralPath $wslPath)) { $wslPath = "wsl.exe" }
  $commandLine = "`"$wslPath`" -d `"$Distro`" -u root -- sleep 2147483647"
  try {
    $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create `
      -Arguments @{ CommandLine = $commandLine } -ErrorAction Stop
    if ($created.ReturnValue -eq 0) {
      if (Wait-WslKeepAlive $Distro) {
        Write-Ok "WSL keep-alive started (PID $($created.ProcessId)) - PostgreSQL stays up while the app runs"
        $script:KeepAliveStarted = $true
        return $true
      }
      try { Stop-Process -Id ([int]$created.ProcessId) -Force -ErrorAction SilentlyContinue } catch {}
    }
  } catch {
    Write-Warn "detached keep-alive launch failed: $($_.Exception.Message)"
  }
  Write-Warn "could not pin the WSL VM - PostgreSQL may stop when WSL shuts the distro down"
  return $false
}

function Start-NativeDatabase {
  $started = $false
  # Native Windows service (postgresql-x64-16, ...) when one is installed.
  foreach ($svc in @(Get-Service -Name "postgresql*" -ErrorAction SilentlyContinue)) {
    if ($svc.Status -eq "Running") { $started = $true; continue }
    Write-Info "starting Windows service $($svc.Name)..."
    try {
      Start-Service -Name $svc.Name -ErrorAction Stop
      $started = $true
    } catch {
      Write-Warn "cannot start service $($svc.Name): $($_.Exception.Message)"
    }
  }
  return $started
}

# Runs `pgrep` inside the distro: it proves the pinned client is actually alive.
# A wsl.exe that exits right after creation leaves the database to be shut down
# together with the VM.
function Confirm-WslKeepAlive([string]$Distro) {
  $wslArgs = @()
  if ($Distro) { $wslArgs += @("-d", $Distro) }
  $wslArgs += @("-u", "root", "--", "pgrep", "-x", "sleep")
  $previousEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $output = @(& wsl.exe @wslArgs 2>$null)
  } catch {
    $output = @()
  } finally {
    $ErrorActionPreference = $previousEap
  }
  return (@($output).Count -gt 0)
}

function Wait-WslKeepAlive([string]$Distro, [int]$Seconds = 12) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (Confirm-WslKeepAlive $Distro) { return $true }
    Start-Sleep -Milliseconds 800
  }
  return (Confirm-WslKeepAlive $Distro)
}

function Start-WslDatabase {
  # 1) Pin the VM BEFORE starting PostgreSQL: starting the database from a single
  #    short-lived client lets WSL's idle shutdown race the boot, and the
  #    database disappears again within seconds.
  # 2) `service postgresql start`, with a pg_ctlcluster fallback for images where
  #    systemd is disabled. Runs as root so no sudo prompt is needed.
  if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) { return $false }
  $distros = @(Get-WslDistros)
  if ($distros.Count -eq 0) { $distros = @("") }
  $bash = 'service postgresql start >/dev/null 2>&1; v=$(ls /etc/postgresql 2>/dev/null | head -n1); test -n $v && pg_ctlcluster $v main start >/dev/null 2>&1; exit 0'

  $previousEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    foreach ($distro in $distros) {
      $label = if ($distro) { $distro } else { "default distro" }
      $null = Start-WslKeepAlive $distro

      $wslArgs = @()
      if ($distro) { $wslArgs += @("-d", $distro) }
      $wslArgs += @("-u", "root", "--", "bash", "-c", $bash)
      Write-Info "starting PostgreSQL inside WSL ($label)..."
      $script:WslDatabaseStarted = $true
      try {
        $output = & wsl.exe @wslArgs 2>&1
        $code = $LASTEXITCODE
      } catch {
        $output = @($_.Exception.Message)
        $code = 1
      }
      if ($code -eq 0) { return $true }
      $detail = (@($output) | Select-Object -First 2) -join " "
      Write-Warn "wsl ($label) exited $code : $detail"
    }
  } finally {
    $ErrorActionPreference = $previousEap
  }
  return $false
}

function Ensure-Database($Target) {
  $dbHost = [string]$Target.Host
  $dbPort = [int]$Target.Port

  $pgpassPath = Get-Setting "PGPASSFILE" ""
  if ($pgpassPath -and -not (Test-Path -LiteralPath $pgpassPath)) {
    Write-Warn "PGPASSFILE does not exist: $pgpassPath"
  }

  $listening = Test-TcpPort $dbHost $dbPort 1200
  if ($listening) {
    Write-Ok "PostgreSQL ${dbHost}:${dbPort} reachable"
  } elseif (Is-LocalDbHost $dbHost) {
    Write-Warn "PostgreSQL ${dbHost}:${dbPort} is not listening"
    Write-Info "trying to start a local PostgreSQL (Windows service / WSL)..."
    $null = Start-NativeDatabase
    if (Wait-TcpPort $dbHost $dbPort 20) { $listening = $true }
    if (-not $listening) {
      $null = Start-WslDatabase
      if (Wait-TcpPort $dbHost $dbPort 60) { $listening = $true }
    }
    if ($listening) { Write-Ok "PostgreSQL ${dbHost}:${dbPort} reachable" }
  } else {
    Write-Warn "PostgreSQL ${dbHost}:${dbPort} is not listening"
  }

  if ($listening) {
    # A listening port is not a usable database: WSL2 forwards the port while
    # PostgreSQL is still booting, and the API then dies with "timeout expired".
    if (Wait-DatabaseHandshake 40) {
      Write-Ok "PostgreSQL login verified"
      return $true
    }
    Write-Err "PostgreSQL is listening on ${dbHost}:${dbPort} but a login did not succeed:"
    Write-Host "        $script:LastDbProbeError"
    Write-Host "        check PGUSER / PGPASSFILE / DATABASE_URL in .env, or the server log"
    return $false
  }

  Write-Err "PostgreSQL unavailable at ${dbHost}:${dbPort}"
  Write-Host "        API / Worker / collect CLI all need PostgreSQL (README > database section)."
  Write-Host "        Try one of:"
  Write-Host "          - WSL:    wsl -d Ubuntu -u root service postgresql start"
  Write-Host "          - Docker: docker compose up -d postgres"
  Write-Host "          - Native: start the PostgreSQL Windows service"
  Write-Host "          - Remote: set DATABASE_URL or PGHOST/PGPORT in .env"
  return $false
}

function Show-DbHint([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $text = Get-Content -LiteralPath $Path -Raw -ErrorAction SilentlyContinue
  if (-not $text) { return }
  if ($text -match "ECONNREFUSED") {
    Write-Warn "API could not reach PostgreSQL (ECONNREFUSED) - start the database and retry."
  } elseif ($text -match "password authentication failed|no pgpass entry|SASL authentication") {
    Write-Warn "PostgreSQL rejected the login - check PGUSER / PGPASSFILE in .env."
  } elseif ($text -match "database .* does not exist|role .* does not exist") {
    Write-Warn "PostgreSQL role or database is missing - create it or update .env."
  }
}

Write-Host ""
Write-Info "Checking PostgreSQL..."
$dbTarget = Resolve-DbTarget
Write-Host "        target: $($dbTarget.Host):$($dbTarget.Port)"
Import-DbEnvironment
if (-not (Ensure-Database $dbTarget)) {
  Write-Host ""
  Write-Err "Startup aborted: database is not reachable"
  Write-Host "         config: $Root\.env"
  exit 1
}

if (Is-LocalDbHost $dbTarget.Host) {
  $dbListenerKind = Get-LocalDbListenerKind ([int]$dbTarget.Port)
  if ($script:WslDatabaseStarted -or $dbListenerKind -eq "wsl") {
    $wslDistro = @(Get-WslDistros) | Select-Object -First 1
    $null = Start-WslKeepAlive $wslDistro
  }
}

$script:StartStamp = Get-Date
Write-Host ""
Write-Info "Sweeping leftover amazon-monitor node processes..."
Stop-RepoNodeProcesses
Write-Info "Checking ports 4000 / 5188..."
Stop-PortListeners 4000
Stop-PortListeners 5188
foreach ($port in 4000, 5188) {
  if (-not (Wait-PortFree $port 10)) {
    Write-Err "port $port is still in use after stopping old processes"
    exit 1
  }
}
Start-Sleep -Seconds 1

Write-Host ""
Start-Logged "API  -> http://localhost:4000" "dev:api" $apiLog $apiErr
Start-Logged "Web  -> http://localhost:5188" "dev:web" $webLog $webErr
Start-Logged "Worker" "worker" $workerLog $workerErr

Write-Host ""
Write-Info "Waiting for API on :4000 ..."
if (-not (Wait-Port 4000 120)) {
  Write-Err "API did not open port 4000 within 120s"
  Show-DbHint $apiErr
  Write-Host "         Check logs:"
  Write-Host "           $apiLog"
  Write-Host "           $apiErr"
  Show-Tail $apiErr
  Show-Tail $apiLog
  exit 1
}
Write-Ok "API listening on http://localhost:4000"
if (-not (Confirm-FreshListener 4000 "API")) { exit 1 }

Write-Info "Waiting for Web on :5188 ..."
if (-not (Wait-Port 5188 60)) {
  Write-Err "Web did not open port 5188 within 60s"
  Write-Host "         Check logs:"
  Write-Host "           $webLog"
  Write-Host "           $webErr"
  Show-Tail $webErr
  Show-Tail $webLog
  exit 1
}
Write-Ok "Web listening on http://localhost:5188"
if (-not (Confirm-FreshListener 5188 "Web")) { exit 1 }

if ($script:KeepAliveStarted) {
  if (@(Get-WslKeepAliveProcesses).Count -gt 0) {
    Write-Ok "WSL keep-alive is still running"
  } else {
    Write-Warn "the WSL keep-alive exited - PostgreSQL may disappear once WSL shuts the distro down"
  }
}

if (-not (Test-TcpPort $dbTarget.Host ([int]$dbTarget.Port) 1000)) {
  Write-Warn "PostgreSQL stopped listening during startup - the app will report database errors"
  Write-Warn "run start.bat again (or keep a WSL terminal open) to bring it back"
}

# Optional HTTP smoke (best-effort)
try {
  $r = Invoke-WebRequest -Uri "http://127.0.0.1:4000/api/health" -UseBasicParsing -TimeoutSec 3
  Write-Ok "API /api/health -> $($r.StatusCode)"
} catch {
  # health route may not exist; fall back to any 4xx/2xx on root
  try {
    $null = Invoke-WebRequest -Uri "http://127.0.0.1:4000/" -UseBasicParsing -TimeoutSec 3
    Write-Ok "API root reachable"
  } catch {
    Write-Host "[WARN] API port is open but HTTP probe failed: $($_.Exception.Message)" -ForegroundColor Yellow
  }
}

Write-Host ""
Write-Host "============================================"
Write-Host "[DONE] Amazon Monitor is up" -ForegroundColor Green
Write-Host "  Web    http://localhost:5188"
Write-Host "  API    http://localhost:4000"
Write-Host "  Logs   $logDir"
Write-Host "  Stop   stop.bat"
Write-Host "============================================"
Write-Host ""
exit 0
