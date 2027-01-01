<#
.SYNOPSIS
  Builds the desktop app on Windows in release mode: the native simulation, hosts\web and the Tauri shell.
.DESCRIPTION
  Needs Rust (cargo) and Bun. With the Blood compiler (on PATH, or named by BLOOD_BIN) the native
  multi-core simulation is built too. Without it, an existing target\bloodfront\skirmish_demo.exe is
  used, or else the app runs the WebAssembly simulation.
  Output: hosts\desktop\src-tauri\target\release\bloodfront-desktop.exe
.PARAMETER InputsOnly
  Stop before the Tauri shell (scripts\run-desktop.ps1 compiles that itself).
.PARAMETER SkipNative
  Do not compile the simulation even if Blood is installed.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\build-desktop.ps1
#>
param([switch]$InputsOnly, [switch]$SkipNative)

Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

# Windows PowerShell does not stop when a program fails.
function Invoke-Checked([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
}

function Assert-Command([string]$Name, [string]$Url) {
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) { throw "$Name not found. Install it from $Url and open a new terminal." }
}

Assert-Command 'bun' 'https://bun.sh'
Assert-Command 'cargo' 'https://rustup.rs'

$root = Split-Path -Parent $PSScriptRoot
$sim = Join-Path $root 'target\bloodfront\skirmish_demo.exe'
$wasm = Join-Path $root 'hosts\web\public\bloodfront_sim.wasm'

$blood = $null
if (-not $SkipNative) {
    if ($env:BLOOD_BIN) {
        if (-not (Test-Path $env:BLOOD_BIN -PathType Leaf)) { throw "BLOOD_BIN is not a file: $env:BLOOD_BIN" }
        $blood = $env:BLOOD_BIN
    } else {
        $command = Get-Command 'blood' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command) { $blood = $command.Source }
    }
}

Push-Location $root
try {
    if ($blood) {
        New-Item -ItemType Directory -Force (Split-Path -Parent $sim) | Out-Null
        Write-Host 'Building the native simulation (use -SkipNative to leave it out)...'
        Invoke-Checked $blood @('build', 'skirmish_demo.main', '--release', '--opt', '3', '-o', $sim)
    } elseif (Test-Path $sim) {
        Write-Host "Using the existing native simulation: $sim"
    } else {
        Write-Warning 'No native simulation: the app will run the slower WebAssembly one.'
    }

    # The app's fallback when the native simulation cannot start. It is not checked in.
    if (-not (Test-Path $wasm)) {
        if ($blood) {
            New-Item -ItemType Directory -Force (Split-Path -Parent $wasm) | Out-Null
            Invoke-Checked $blood @('build', 'examples/skirmish_demo', '--release', '--opt', '3', '--target', 'wasm32-unknown-unknown', '--emit', 'cdylib', '-o', $wasm)
        } elseif (Test-Path $sim) {
            Write-Warning "$wasm is missing, so there is no fallback if the native simulation cannot start."
        } else {
            throw "There is no simulation to run. Copy hosts/web/public/bloodfront_sim.wasm from a machine that has built it to $wasm, or install the Blood compiler."
        }
    }

    Push-Location 'hosts\web'
    try {
        if (-not (Test-Path 'node_modules')) { Invoke-Checked 'bun' @('install', '--frozen-lockfile') }
        Invoke-Checked 'bun' @('run', 'build')
    } finally {
        Pop-Location
    }

    if ($InputsOnly) { return }

    Invoke-Checked 'cargo' @('build', '--release', '--manifest-path', 'hosts\desktop\src-tauri\Cargo.toml')
    $targetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $root 'hosts\desktop\src-tauri\target' }
    $out = Join-Path $targetDir 'release'
    if (Test-Path $sim) { Copy-Item -Force $sim (Join-Path $out 'skirmish_demo.exe') }
    Write-Host (Join-Path $out 'bloodfront-desktop.exe')
} finally {
    Pop-Location
}
