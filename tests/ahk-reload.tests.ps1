#Requires -Version 5.1
. "$PSScriptRoot\Common.ps1"

$repoRoot         = Split-Path -Parent $PSScriptRoot
$reloadScript     = Join-Path $repoRoot 'ahk\reload-prompt-pad.ps1'
$authorizedScript = [IO.Path]::GetFullPath((Join-Path $repoRoot 'ahk\workflows_prompt_pad.ahk'))
$powerShellExe    = Join-Path $PSHOME 'powershell.exe'

function Invoke-ReloadListOnly {
    Get-ChildOutput -Command $powerShellExe -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $reloadScript, '-ListOnly')
}

function Get-InstanceLines {
    param([string]$Output)
    @([regex]::Matches($Output, '(?m)^INSTANCE;PID=(\d+);KIND=([A-Z]+);SCRIPT=(.+)$') | ForEach-Object {
        [pscustomobject]@{
            ProcessId  = [int]$_.Groups[1].Value
            Kind       = $_.Groups[2].Value
            ScriptPath = $_.Groups[3].Value.Trim()
        }
    })
}

$startupDir    = [Environment]::GetFolderPath('Startup')
$startupBefore = @(Get-ChildItem -LiteralPath $startupDir -Filter '*.lnk' -ErrorAction SilentlyContinue |
    Select-Object FullName, LastWriteTimeUtc)

$listOnly = Invoke-ReloadListOnly

Assert-Equal 0 $listOnly.ExitCode 'ListOnly termina com codigo 0'
Assert-TextContains -Text $listOnly.Output -Fragment 'Modos em sincronia (9)' -Message 'mode-sync reporta nove modos'
foreach ($mode in @('RESEARCH.DEEP', 'DELIVER', 'REVIEW', 'COMMIT', 'BUG.INV', 'BUG.FIX', 'DEBUG', 'AUDIT.FIX', 'BRAIN')) {
    Assert-TextContains -Text $listOnly.Output -Fragment $mode -Message ("mode-sync inclui {0}" -f $mode)
}

foreach ($file in $startupBefore) {
    $after = Get-Item -LiteralPath $file.FullName -ErrorAction SilentlyContinue
    Assert-True ($after -and $after.LastWriteTimeUtc -eq $file.LastWriteTimeUtc) ("ListOnly nao toca no Startup: {0}" -f (Split-Path -Leaf $file.FullName))
}

$exeMatch = [regex]::Match($listOnly.Output, '(?m)^EXE;(.+)$')
Assert-True $exeMatch.Success 'ListOnly reporta o executavel (EXE;)'

$ahkExe = if ($exeMatch.Success) { $exeMatch.Groups[1].Value.Trim() } else { $null }
if (-not $ahkExe -or -not (Test-Path -LiteralPath $ahkExe -PathType Leaf)) {
    Assert-True $false 'AutoHotkey executavel indisponivel; testes de processo nao podem rodar'
    Complete-Tests -Suite 'ahk-reload'
}

$authorizedProcs = @(Get-CimInstance Win32_Process -Filter "Name LIKE 'AutoHotkey%'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.ToLowerInvariant().Contains($authorizedScript.ToLowerInvariant()) })
if ($authorizedProcs.Count -gt 0) {
    $instanceLines = @(Get-InstanceLines -Output $listOnly.Output)
    $exact = @($instanceLines | Where-Object {
        $_.Kind -eq 'AUTHORIZED' -and [string]::Equals($_.ScriptPath, $authorizedScript, [StringComparison]::OrdinalIgnoreCase)
    })
    Assert-True ($exact.Count -gt 0) 'instancia do repositorio incluida com o caminho normalizado exato'

    $repoPids = @($authorizedProcs | ForEach-Object { [int]$_.ProcessId })
    Assert-True (@($exact | Where-Object { $repoPids -contains $_.ProcessId }).Count -gt 0) 'PID da instancia do repositorio aparece no ListOnly'

    $foreign = @($instanceLines | Where-Object {
        $_.Kind -eq 'AUTHORIZED' -and -not [string]::Equals($_.ScriptPath, $authorizedScript, [StringComparison]::OrdinalIgnoreCase)
    })
    Assert-True ($foreign.Count -eq 0) 'nenhuma instancia AUTHORIZED fora do caminho autorizado'
}
else {
    Write-Host '  SKIP  instancia do repositorio nao esta rodando'
}

$tempRoot = New-TempRoot -Name 'ahk-reload'
$tempPids = New-Object System.Collections.Generic.List[int]
try {
    $plainA  = Join-Path $tempRoot 'plain-a'
    $plainB  = Join-Path $tempRoot 'plain-b'
    $similar = Join-Path $tempRoot 'similar'
    $spaces  = Join-Path $tempRoot 'pad with spaces'
    foreach ($dir in @($plainA, $plainB, $similar, $spaces)) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
    }

    $tempScripts = @(
        (Join-Path $plainA 'workflows_prompt_pad.ahk'),
        (Join-Path $plainB 'workflows_prompt_pad.ahk'),
        (Join-Path $similar 'backup_codex_prompt_pad.ahk'),
        (Join-Path $spaces 'workflows_prompt_pad.ahk'),
        (Join-Path $spaces 'codex_prompt_pad.ahk')
    )
    foreach ($script in $tempScripts) {
        Set-Content -LiteralPath $script -Value 'Sleep 60000' -Encoding ASCII
    }

    foreach ($script in $tempScripts) {
        $proc = Start-Process -FilePath $ahkExe -ArgumentList ('"' + $script + '"') -PassThru
        $tempPids.Add([int]$proc.Id)
    }

    $visibilityDeadline = (Get-Date).AddSeconds(10)
    $visible = @()
    do {
        Start-Sleep -Milliseconds 300
        $visible = @(Get-CimInstance Win32_Process -Filter "Name LIKE 'AutoHotkey%'" -ErrorAction SilentlyContinue |
            Where-Object { $tempPids -contains [int]$_.ProcessId })
    } while ($visible.Count -lt $tempPids.Count -and (Get-Date) -lt $visibilityDeadline)
    Assert-Equal $tempPids.Count $visible.Count 'processos temporarios de teste ativos'

    $listOnly2  = Invoke-ReloadListOnly
    $lowerOut   = $listOnly2.Output.ToLowerInvariant()

    Assert-Equal 0 $listOnly2.ExitCode 'ListOnly continua com codigo 0 com scripts homonimos ativos'
    Assert-TextContains -Text $listOnly2.Output -Fragment 'Modos em sincronia (9)' -Message 'mode-sync continua reportando nove modos'

    foreach ($script in $tempScripts) {
        Assert-True (-not $lowerOut.Contains($script.ToLowerInvariant())) ("ListOnly nao inclui script temporario: {0}" -f $script)
    }
    foreach ($tmpPid in $tempPids) {
        Assert-True (-not $listOnly2.Output.Contains(("INSTANCE;PID={0};" -f $tmpPid))) ("ListOnly nao inclui PID temporario: {0}" -f $tmpPid)
    }
    Assert-True (-not $lowerOut.Contains('backup_codex_prompt_pad')) 'ListOnly nao inclui nome similar (backup_codex_prompt_pad)'
    Assert-True (-not $lowerOut.Contains('codex_prompt_pad.ahk')) 'ListOnly nunca aceita codex_prompt_pad.ahk'

    foreach ($tmpPid in $tempPids) {
        Assert-True ([bool](Get-Process -Id $tmpPid -ErrorAction SilentlyContinue)) ("ListOnly nao encerra o processo temporario {0}" -f $tmpPid)
    }

    $authorizedOnly = @(Get-InstanceLines -Output $listOnly2.Output | Where-Object { $_.Kind -eq 'AUTHORIZED' })
    $foreignAuthorized = @($authorizedOnly | Where-Object {
        -not [string]::Equals($_.ScriptPath, $authorizedScript, [StringComparison]::OrdinalIgnoreCase)
    })
    Assert-True ($foreignAuthorized.Count -eq 0) 'todas as instancias AUTHORIZED usam o caminho exato'
}
finally {
    foreach ($tmpPid in $tempPids) {
        Stop-Process -Id $tmpPid -Force -ErrorAction SilentlyContinue
    }
}

Complete-Tests -Suite 'ahk-reload'
