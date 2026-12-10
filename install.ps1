$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$TargetDir = Join-Path $HOME ".gemini\config\plugins\agy-hifox"

if (-not (Test-Path (Join-Path $ScriptDir "plugin.json"))) {
  Write-Error "plugin.json not found in $ScriptDir"
  exit 1
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js (>= 18) is required to run HiFox Tasks plugin."
  exit 1
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Error "npm is required to install runtime dependencies."
  exit 1
}

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

$ResolvedScript = (Resolve-Path $ScriptDir).Path
$ResolvedTarget = (Resolve-Path $TargetDir).Path

if ($ResolvedScript -ne $ResolvedTarget) {
  $Files = @(
    "plugin.json",
    "mcp_config.json",
    "package.json",
    "package-lock.json",
    "server.mjs",
    "proxy.mjs",
    "cookie-jar.mjs",
    "hifox-api.mjs",
    "workspace-config.mjs",
    "updater.mjs",
    "README.md",
    "install.sh",
    "install.ps1",
    ".gitignore"
  )
  foreach ($File in $Files) {
    $Src = Join-Path $ResolvedScript $File
    if (Test-Path $Src) {
      Copy-Item -Force $Src (Join-Path $ResolvedTarget $File)
    }
  }

  $Dirs = @("assets", "rules", "dist", "src", "scripts", "docs")
  foreach ($Dir in $Dirs) {
    $SrcDir = Join-Path $ResolvedScript $Dir
    $DstDir = Join-Path $ResolvedTarget $Dir
    if (Test-Path $SrcDir) {
      if (Test-Path $DstDir) {
        Remove-Item -Recurse -Force $DstDir
      }
      Copy-Item -Recurse -Force $SrcDir $DstDir
    }
  }
}

if (Test-Path (Join-Path $ResolvedTarget "package-lock.json")) {
  npm ci --omit=dev --prefix $ResolvedTarget
  if ($LASTEXITCODE -ne 0) {
    npm install --omit=dev --prefix $ResolvedTarget
  }
} else {
  npm install --omit=dev --prefix $ResolvedTarget
}

if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}

$Manifest = Get-Content (Join-Path $ResolvedTarget "plugin.json") -Raw | ConvertFrom-Json
Write-Host "Installed agy-hifox plugin v$($Manifest.version) to $ResolvedTarget"
