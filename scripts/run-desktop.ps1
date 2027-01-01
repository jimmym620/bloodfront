<#
.SYNOPSIS
  Builds the simulation and hosts\web, then runs the desktop app on Windows in debug mode.
.DESCRIPTION
  See scripts\build-desktop.ps1 for what is needed. For benchmarks, prefer the release build it makes.
.PARAMETER SkipNative
  Do not compile the simulation even if Blood is installed.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\run-desktop.ps1
#>
param([switch]$SkipNative)

Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
& (Join-Path $PSScriptRoot 'build-desktop.ps1') -InputsOnly -SkipNative:$SkipNative

$sim = Join-Path $root 'target\bloodfront\skirmish_demo.exe'
if (Test-Path $sim) { $env:BLOODFRONT_SIM_BIN = $sim }
& cargo run --manifest-path (Join-Path $root 'hosts\desktop\src-tauri\Cargo.toml')
exit $LASTEXITCODE
