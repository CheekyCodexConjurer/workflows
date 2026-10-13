#Requires -Version 5.1
param([Parameter(Mandatory=$true)][string]$Ledger,
      [Parameter(Mandatory=$true)][string]$Table,
      [Parameter(Mandatory=$true)][string]$AbResult,
      [string]$DistributionRoot, [string]$CodexRoot, [string]$HermesHome,
      [string]$GeminiRoot, [string]$BackupRoot,
      [switch]$CheckOnly, [switch]$DryRun)
$ErrorActionPreference = 'Stop'
$promotionRepo = Split-Path -Parent $PSScriptRoot
& node (Join-Path $PSScriptRoot 'check-workflows-promotion.mjs') --ab $AbResult `
    --skill (Join-Path $promotionRepo '.agents\skills\workflows') --ledger $Ledger --table $Table
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($CheckOnly) { exit 0 }
$syncArgs = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
    (Join-Path $PSScriptRoot 'sync-delivery.ps1'),'-RepoRoot',$promotionRepo,'-SkipAhk')
foreach ($name in @('DistributionRoot','CodexRoot','HermesHome','GeminiRoot','BackupRoot')) {
    $value = Get-Variable -Name $name -ValueOnly
    if ($value) { $syncArgs += @('-'+$name,$value) }
}
if ($DryRun) { $syncArgs += '-DryRun' }
& powershell.exe @syncArgs
exit $LASTEXITCODE
