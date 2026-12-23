#Requires -Version 5.1
<#
.SYNOPSIS
    Syncs the managed WORKFLOWS block from AGENTS.md into Gemini, Claude, and Codex global files.
.NOTES
    If Windows RemoteSigned flags the repo folder as Internet zone, run with:
    powershell -NoProfile -ExecutionPolicy Bypass -File .\sync-harnesses.ps1 [-Check]
#>
[CmdletBinding()]
param(
    [switch]$Check
)

$ErrorActionPreference = 'Stop'
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$repoRoot = $PSScriptRoot
$agentsPath = Join-Path $repoRoot 'AGENTS.md'
$skillPath = Join-Path $repoRoot 'SKILL.md'
$startMarker = '<!-- WORKFLOWS_START -->'
$endMarker = '<!-- WORKFLOWS_END -->'
$maxRuleBytes = 22000

function Read-Utf8Lf {
    param([Parameter(Mandatory)][string]$Path)
    ([System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)) -replace "`r`n", "`n"
}

function Get-MarkerState {
    param(
        [Parameter(Mandatory)][AllowEmptyString()][string]$Text,
        [Parameter(Mandatory)][string]$Label
    )
    $startMatches = [regex]::Matches($Text, [regex]::Escape($startMarker))
    $endMatches = [regex]::Matches($Text, [regex]::Escape($endMarker))
    if ($startMatches.Count -ne $endMatches.Count -or $startMatches.Count -gt 1) {
        throw "Malformed WORKFLOWS markers in ${Label}: start=$($startMatches.Count), end=$($endMatches.Count)"
    }
    if ($startMatches.Count -eq 1) {
        $startIndex = $startMatches[0].Index
        $endIndex = $endMatches[0].Index
        if ($endIndex -le $startIndex) {
            throw "Reversed WORKFLOWS markers in $Label"
        }
        return [pscustomobject]@{
            Present   = $true
            Start     = $startIndex
            EndLength = ($endIndex + $endMarker.Length) - $startIndex
        }
    }
    return [pscustomobject]@{ Present = $false; Start = -1; EndLength = 0 }
}

$agentsRaw = Read-Utf8Lf -Path $agentsPath
$agentsBytes = [System.Text.Encoding]::UTF8.GetByteCount($agentsRaw)
if ($agentsBytes -gt $maxRuleBytes) {
    throw "AGENTS.md exceeds safe size limit: $agentsBytes > $maxRuleBytes bytes"
}

$srcMarkers = Get-MarkerState -Text $agentsRaw -Label $agentsPath
if (-not $srcMarkers.Present) {
    throw "Missing WORKFLOWS_START/WORKFLOWS_END markers in $agentsPath"
}
$managedBlock = $agentsRaw.Substring($srcMarkers.Start, $srcMarkers.EndLength).TrimEnd()

$targets = @(
    (Join-Path $env:USERPROFILE '.gemini\config\GEMINI.md'),
    (Join-Path $env:USERPROFILE '.claude\CLAUDE.md'),
    (Join-Path $env:USERPROFILE '.codex\AGENTS.md')
)

$skillTargets = @(
    (Join-Path $env:USERPROFILE '.gemini\config\skills\workflows\SKILL.md'),
    (Join-Path $env:USERPROFILE '.codex\skills\workflows\SKILL.md')
)

$staleCopies = @(
    (Join-Path $env:USERPROFILE '.gemini\config\skills\workflows\AGENTS.md'),
    (Join-Path $env:USERPROFILE '.codex\skills\workflows\AGENTS.md')
)

$drift = [System.Collections.Generic.List[string]]::new()
$pendingWrites = [System.Collections.Generic.List[pscustomobject]]::new()

# Validate all global targets before writing any file to prevent partial skew.
foreach ($target in $targets) {
    if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
        $drift.Add("MISSING: $target")
        if (-not $Check) {
            throw "Target global instruction file not found: $target"
        }
        continue
    }

    $normalized = Read-Utf8Lf -Path $target
    $m = Get-MarkerState -Text $normalized -Label $target
    if ($m.Present) {
        $updated = $normalized.Substring(0, $m.Start) + $managedBlock + $normalized.Substring($m.Start + $m.EndLength)
    } elseif ([string]::IsNullOrWhiteSpace($normalized)) {
        $updated = $managedBlock + "`n"
    } else {
        $updated = $normalized.TrimEnd() + "`n`n" + $managedBlock + "`n"
    }
    if (-not $updated.EndsWith("`n")) { $updated += "`n" }

    $updatedBytes = [System.Text.Encoding]::UTF8.GetByteCount($updated)
    if ($updatedBytes -gt $maxRuleBytes) {
        throw "Synced file would exceed safe size limit ($maxRuleBytes bytes): $target ($updatedBytes bytes)"
    }

    if ($normalized -ne $updated) {
        $drift.Add("OUT_OF_SYNC: $target ($updatedBytes bytes)")
        $pendingWrites.Add([pscustomobject]@{ Kind = 'SYNCED'; Path = $target; Content = $updated; Bytes = $updatedBytes })
    } else {
        Write-Host "OK: $target ($updatedBytes bytes)"
    }
}

$skillRaw = Read-Utf8Lf -Path $skillPath
foreach ($st in $skillTargets) {
    $dir = Split-Path -Parent $st
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) { continue }
    $cur = if (Test-Path -LiteralPath $st -PathType Leaf) { Read-Utf8Lf -Path $st } else { '' }
    if ($cur -ne $skillRaw) {
        $drift.Add("OUT_OF_SYNC_SKILL: $st")
        $pendingWrites.Add([pscustomobject]@{ Kind = 'SYNCED_SKILL'; Path = $st; Content = $skillRaw; Bytes = [System.Text.Encoding]::UTF8.GetByteCount($skillRaw) })
    } else {
        Write-Host "OK_SKILL: $st"
    }
}

$pendingRemovals = [System.Collections.Generic.List[string]]::new()
foreach ($sc in $staleCopies) {
    if (Test-Path -LiteralPath $sc -PathType Leaf) {
        $drift.Add("STALE_COPY: $sc")
        $pendingRemovals.Add($sc)
    }
}

if (-not $Check) {
    foreach ($w in $pendingWrites) {
        $tmpPath = "$($w.Path).tmp-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        try {
            [System.IO.File]::WriteAllText($tmpPath, $w.Content, $utf8NoBom)
            if (Test-Path -LiteralPath $w.Path -PathType Leaf) {
                [System.IO.File]::Replace($tmpPath, $w.Path, [NullString]::Value)
            } else {
                [System.IO.File]::Move($tmpPath, $w.Path)
            }
        } finally {
            if (Test-Path -LiteralPath $tmpPath -PathType Leaf) {
                Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
            }
        }
        Write-Host "$($w.Kind): $($w.Path) ($($w.Bytes) bytes)"
    }

    foreach ($sc in $pendingRemovals) {
        Remove-Item -LiteralPath $sc -Force
        Write-Host "REMOVED_STALE: $sc"
    }
}

if ($Check -and $drift.Count -gt 0) {
    Write-Host ("DRIFT ({0}):`n - {1}" -f $drift.Count, ($drift -join "`n - "))
    exit 1
}

Write-Host "AGENTS.md core: $agentsBytes bytes | max: $maxRuleBytes bytes"
