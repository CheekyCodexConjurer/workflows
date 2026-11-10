#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Roll back every change made by the dsh-context-guard installation.
.DESCRIPTION
    The context-guard rollout touched exactly three things outside the repo:
      1. $DSH_HOME\plugins\dsh-context-guard\            (new directory)
      2. $DSH_HOME\cordis.patch.yml                     (one inserted plugin row)
      3. $DSH_HOME\profiles\desktop\cordis.patch.yml    (one inserted plugin row)
    Nothing else was modified: no DSH source, no app.asar, no agy plugin, no
    session log, no git history. The native token-based compaction backend keeps
    its configuration untouched, so removing this plugin restores the exact
    pre-change behaviour.
    The script is idempotent and never touches session history.
.PARAMETER RestoreConfig
    Restore the two cordis.patch.yml files from the timestamped backup instead of
    only removing the inserted row. Use when the row removal cannot find its anchor.
.PARAMETER BackupDir
    Backup directory to restore from. Defaults to the newest
    $DSH_HOME\backups\context-guard-* directory.
.EXAMPLE
    pwsh -File tools\context-guard-rollback.ps1
    pwsh -File tools\context-guard-rollback.ps1 -RestoreConfig
#>
[CmdletBinding()]
param(
    [switch]$RestoreConfig,
    [string]$BackupDir
)

$ErrorActionPreference = 'Stop'

$ResolvedHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$PluginDir = Join-Path $ResolvedHome 'plugins\dsh-context-guard'
$Patches = @(
    (Join-Path $ResolvedHome 'cordis.patch.yml'),
    (Join-Path $ResolvedHome 'profiles\desktop\cordis.patch.yml')
)

function Write-Step($text) { Write-Host "  $text" }

if (-not (Test-Path $ResolvedHome)) { throw "DSH home not found at $ResolvedHome" }

Write-Host 'Rolling back dsh-context-guard'
Write-Host "  DSH home: $ResolvedHome"
Write-Host ''

Write-Host '1. Configuration'
if ($RestoreConfig) {
    if (-not $BackupDir) {
        $BackupDir = Get-ChildItem (Join-Path $ResolvedHome 'backups') -Directory -Filter 'context-guard-*' -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty FullName
    }
    if (-not $BackupDir -or -not (Test-Path $BackupDir)) {
        throw 'No context-guard backup directory found; cannot use -RestoreConfig.'
    }
    Write-Step "backup: $BackupDir"
    $pairs = @(
        @{ Source = 'cordis.patch.yml.home'; Target = $Patches[0] },
        @{ Source = 'cordis.patch.yml.desktop'; Target = $Patches[1] }
    )
    foreach ($pair in $pairs) {
        $source = Join-Path $BackupDir $pair.Source
        if (Test-Path $source) {
            Copy-Item -LiteralPath $source -Destination $pair.Target -Force
            Write-Step "restored $($pair.Target)"
        }
    }
}
else {
    foreach ($patch in $Patches) {
        if (-not (Test-Path $patch)) { Write-Step "missing, skipped: $patch"; continue }
        $lines = @(Get-Content -LiteralPath $patch)
        if (-not ($lines | Where-Object { $_ -match 'dsh-context-guard' })) {
            Write-Step "no context-guard row: $patch"; continue
        }
        $kept = New-Object System.Collections.Generic.List[string]
        $index = 0
        while ($index -lt $lines.Count) {
            if ($lines[$index] -match '^\s*- id:\s*dsh-context-guard\s*$') {
                $index += 1
                while ($index -lt $lines.Count -and $lines[$index] -match '^\s{6,}\S') { $index += 1 }
                while ($kept.Count -gt 0 -and [string]::IsNullOrWhiteSpace($kept[$kept.Count - 1])) {
                    $kept.RemoveAt($kept.Count - 1)
                }
                continue
            }
            $kept.Add($lines[$index])
            $index += 1
        }
        Set-Content -LiteralPath $patch -Value $kept -Encoding utf8NoBOM
        Write-Step "row removed: $patch"
    }
}
Write-Host ''

Write-Host '2. Plugin directory'
if (-not (Test-Path $PluginDir)) {
    Write-Step 'already absent'
}
else {
    $resolved = (Resolve-Path -LiteralPath $PluginDir).Path
    $expectedParent = (Resolve-Path -LiteralPath (Join-Path $ResolvedHome 'plugins')).Path
    if ($resolved -ne $PluginDir) { throw "refusing to delete unexpected path: $resolved" }
    if ((Split-Path -Parent $resolved) -ne $expectedParent) { throw "refusing to delete outside $expectedParent" }
    Remove-Item -LiteralPath $resolved -Recurse -Force
    Write-Step "removed $resolved"
}
Write-Host ''

Write-Host '3. Left untouched (by design)'
Write-Step 'the native token-based compaction backend and its config'
Write-Step 'session history, session logs, and the projection cache'
Write-Step 'the dsh-agy plugin and its patches'
Write-Step 'the delegation plugin, the workflow guard, AGENTS.md and RULES-*.md'
Write-Step 'git history in the workflows repository'
Write-Host ''

Write-Host 'Rollback complete. Restart DSH so the profile reloads without the plugin.'
Write-Host 'No conversation history was deleted at any point.'
