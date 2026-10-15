#Requires -Version 5.1
# Shared assertion helpers for the versioned test suites.
# Usage: . "$PSScriptRoot\Common.ps1"; <testes>; Complete-Tests -Suite 'nome'

$script:Passes = 0
$script:Failures = New-Object System.Collections.Generic.List[string]
$script:TempRoots = New-Object System.Collections.Generic.List[string]

function Assert-True {
    param([Parameter(Mandatory)][bool]$Condition, [Parameter(Mandatory)][string]$Message)
    if ($Condition) { $script:Passes++; return }
    $script:Failures.Add($Message)
    Write-Host ("  FAIL  {0}" -f $Message) -ForegroundColor Red
}

function Assert-Equal {
    param($Expected, $Actual, [Parameter(Mandatory)][string]$Message)
    Assert-True ($Expected -eq $Actual) ("{0} | esperado: <{1}> obtido: <{2}>" -f $Message, $Expected, $Actual)
}

function Assert-FileExists {
    param([Parameter(Mandatory)][string]$Path, [string]$Message)
    if (-not $Message) { $Message = "arquivo existe: $Path" }
    Assert-True (Test-Path -LiteralPath $Path -PathType Leaf) $Message
}

function Assert-FileMissing {
    param([Parameter(Mandatory)][string]$Path, [string]$Message)
    if (-not $Message) { $Message = "arquivo ausente: $Path" }
    Assert-True (-not (Test-Path -LiteralPath $Path)) $Message
}

function Assert-TextContains {
    param([Parameter(Mandatory)][string]$Text, [Parameter(Mandatory)][string]$Fragment, [string]$Message)
    if (-not $Message) { $Message = "texto contem: $Fragment" }
    Assert-True ($Text.Contains($Fragment)) $Message
}

function Assert-TextEquals {
    param([Parameter(Mandatory)][string]$Expected, [Parameter(Mandatory)][string]$Actual, [Parameter(Mandatory)][string]$Message)
    Assert-True ($Expected -ceq $Actual) $Message
}

function New-TempRoot {
    param([string]$Name = 'workflows-test')
    $suffix = [guid]::NewGuid().ToString('N').Substring(0, 8)
    $root = Join-Path ([IO.Path]::GetTempPath()) ("{0}-{1}-{2}" -f $Name, (Get-Date -Format 'yyyyMMddHHmmss'), $suffix)
    New-Item -ItemType Directory -Force -Path $root | Out-Null
    # As raizes temporarias ficavam para sempre em %TEMP%: cada execucao das suites PS deixava dezenas
    # de diretorios. Medido nesta auditoria: ~20.000 diretorios (~30 GB) encheram o disco e
    # bloquearam a prova de mutacao com ENOSPC. Complete-Tests remove o que a execucao criou.
    $script:TempRoots.Add($root) | Out-Null
    return $root
}

function Remove-TempRoots {
    foreach ($root in @($script:TempRoots)) {
        if ($root -and (Test-Path -LiteralPath $root)) {
            Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

function Get-ChildOutput {
    param(
        [Parameter(Mandatory)][string]$Command,
        [string[]]$Arguments = @()
    )
    $output = & $Command @Arguments 2>&1 | Out-String
    return @{ Output = $output; ExitCode = $LASTEXITCODE }
}

function Complete-Tests {
    param([string]$Suite = 'tests')
    Write-Host ("{0}: {1} passaram, {2} falharam" -f $Suite, $script:Passes, $script:Failures.Count)
    Remove-TempRoots
    if ($script:Failures.Count -gt 0) { exit 1 }
    exit 0
}
