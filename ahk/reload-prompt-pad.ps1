#Requires -Version 5.1
<#
.SYNOPSIS
  Recarrega a instancia ativa do Prompt Pad deste repositorio.
.DESCRIPTION
  Confere que os modos do script AHK refletem a tabela de modos do SKILL.md,
  descobre o executavel do AutoHotkey v2, encerra somente as instancias deste
  script (identificadas pela linha de comando, sem PID fixo), reaponta o atalho
  de Startup quando existir, inicia o script atualizado e confirma que ele esta
  rodando. Nao toca em outros processos do AutoHotkey.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$repoRoot        = Split-Path -Parent $PSScriptRoot
$scriptPath      = Join-Path $PSScriptRoot 'workflows_prompt_pad.ahk'
$skillPath       = Join-Path $repoRoot '.agents\skills\workflows\SKILL.md'
$instancePattern = '(workflows_prompt_pad|codex_prompt_pad)\.ahk'

if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
    throw "Script AHK nao encontrado: $scriptPath"
}

function Get-ModesFromSkill {
    param([string]$Path)
    $raw = Get-Content -LiteralPath $Path -Raw -Encoding UTF8
    [regex]::Matches($raw, '(?m)^\|\s*`([A-Z][A-Z0-9.]*)`\s*\|') |
        ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
}

function Get-ModesFromAhk {
    param([string]$Path)
    $raw = Get-Content -LiteralPath $Path -Raw -Encoding UTF8
    [regex]::Matches($raw, '\$workflows mode=([A-Z][A-Z0-9.]*)') |
        ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
}

if (Test-Path -LiteralPath $skillPath -PathType Leaf) {
    $skillModes = @(Get-ModesFromSkill -Path $skillPath)
    $ahkModes   = @(Get-ModesFromAhk -Path $scriptPath)
    $missing    = @($skillModes | Where-Object { $ahkModes -notcontains $_ })
    $extra      = @($ahkModes | Where-Object { $skillModes -notcontains $_ })
    if ($missing.Count -gt 0 -or $extra.Count -gt 0) {
        throw ("AHK fora de sincronia com SKILL.md. Faltando no AHK: [{0}]; sobrando no AHK: [{1}]" -f ($missing -join ', '), ($extra -join ', '))
    }
    Write-Host ("Modos em sincronia ({0}): {1}" -f $skillModes.Count, ($skillModes -join ', '))
}
else {
    Write-Warning "SKILL.md nao encontrado; pulando a checagem de sincronia: $skillPath"
}

$instances = @(Get-CimInstance Win32_Process -Filter "Name LIKE 'AutoHotkey%'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -match $instancePattern })

function Resolve-AutoHotkeyExecutable {
    param([object[]]$Instances)

    foreach ($proc in $Instances) {
        if ($proc.CommandLine -match '^"([^"]*AutoHotkey[^"]*\.exe)"') {
            $candidate = $Matches[1]
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
        }
    }

    foreach ($key in @('HKCU:\SOFTWARE\AutoHotkey', 'HKLM:\SOFTWARE\AutoHotkey')) {
        $installDir = (Get-ItemProperty -Path $key -ErrorAction SilentlyContinue).InstallDir
        if ($installDir) {
            foreach ($rel in @('v2\AutoHotkey64.exe', 'AutoHotkey64.exe', 'v2\AutoHotkey.exe', 'AutoHotkey.exe')) {
                $candidate = Join-Path $installDir $rel
                if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
            }
        }
    }

    $command = Get-Command AutoHotkey64.exe, AutoHotkey.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { return $command.Source }

    foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, (Join-Path $env:LOCALAPPDATA 'Programs'))) {
        if ([string]::IsNullOrWhiteSpace($base)) { continue }
        foreach ($rel in @('AutoHotkey\v2\AutoHotkey64.exe', 'AutoHotkey\AutoHotkey64.exe', 'AutoHotkey\v2\AutoHotkey.exe', 'AutoHotkey\AutoHotkey.exe')) {
            $candidate = Join-Path $base $rel
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
        }
    }

    return $null
}

$exe = Resolve-AutoHotkeyExecutable -Instances $instances
if (-not $exe) {
    throw 'AutoHotkey v2 nao encontrado. Instale o AutoHotkey v2 e rode de novo.'
}

$startupDir = [Environment]::GetFolderPath('Startup')
if (Test-Path -LiteralPath $startupDir) {
    $shell = New-Object -ComObject WScript.Shell
    Get-ChildItem -LiteralPath $startupDir -Filter '*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {
        $shortcut = $shell.CreateShortcut($_.FullName)
        if ($shortcut.TargetPath -match 'AutoHotkey' -and $shortcut.Arguments -match $instancePattern) {
            $shortcut.TargetPath = $exe
            $shortcut.Arguments = '"' + $scriptPath + '"'
            $shortcut.WorkingDirectory = $PSScriptRoot
            $shortcut.Save()
            Write-Host ("Atalho de Startup atualizado: {0}" -f $_.Name)
        }
    }
}

foreach ($proc in $instances) {
    Write-Host ("Encerrando instancia: PID {0} ({1})" -f $proc.ProcessId, $proc.CommandLine)
    Stop-Process -Id $proc.ProcessId -Force
}
if ($instances.Count -gt 0) { Start-Sleep -Milliseconds 500 }

Start-Process -FilePath $exe -ArgumentList ('"' + $scriptPath + '"')
Start-Sleep -Seconds 1

$running = @(Get-CimInstance Win32_Process -Filter "Name LIKE 'AutoHotkey%'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -match 'workflows_prompt_pad\.ahk' })
if ($running.Count -eq 0) {
    throw 'O script nao ficou ativo apos a recarga.'
}

Write-Host ("Prompt Pad ativo: PID {0} -> {1}" -f (($running | ForEach-Object { $_.ProcessId }) -join ', '), $scriptPath)
