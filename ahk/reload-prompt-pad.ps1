#Requires -Version 5.1
<#
.SYNOPSIS
  Recarrega a instancia ativa do Prompt Pad deste repositorio.
.DESCRIPTION
  Confere que os modos do script AHK refletem a tabela de modos do SKILL.md,
  descobre o executavel do AutoHotkey v2, seleciona as instancias cujo argumento
  de script, apos o parsing fiel da linha de comando, aponta exatamente para o
  caminho autorizado (comparacao exata, sem diferenciar maiusculas) ou para um
  caminho legado constante, encerra somente essas instancias, reaponta o atalho
  de Startup apenas quando ele ja aponta para um desses caminhos, inicia o script
  atualizado e confirma a nova instancia pelo caminho exato. Com -ListOnly, faz a
  descoberta do executavel, a selecao de instancias e a checagem de sincronia,
  imprime as instancias selecionadas em linhas legiveis por maquina
  (INSTANCE;PID=..;KIND=..;SCRIPT=..) e sai antes de encerrar, iniciar ou tocar no
  Startup. Nao toca em outros processos do AutoHotkey.
#>
[CmdletBinding()]
param(
    [switch]$ListOnly
)

$ErrorActionPreference = 'Stop'

$repoRoot    = Split-Path -Parent $PSScriptRoot
$scriptPath  = Join-Path $PSScriptRoot 'workflows_prompt_pad.ahk'
$skillPath   = Join-Path $repoRoot '.agents\skills\workflows\SKILL.md'
$authorizedScriptPath = [IO.Path]::GetFullPath($scriptPath)

$legacyScriptPaths = @(
    'E:\Repositories\codex-workflows-prompt-pad\ahk\codex_prompt_pad.ahk'
)

if (-not ('Win32.CommandLineNative' -as [type])) {
    Add-Type -Namespace 'Win32' -Name 'CommandLineNative' -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("shell32.dll", SetLastError = true)]
public static extern System.IntPtr CommandLineToArgvW([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string lpCmdLine, out int pNumArgs);

[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
public static extern System.IntPtr LocalFree(System.IntPtr hMem);
'@
}

function ConvertTo-ArgumentList {
    param([string]$CommandLine)

    if ([string]::IsNullOrWhiteSpace($CommandLine)) { return }
    $argCount = 0
    $argPtr = [Win32.CommandLineNative]::CommandLineToArgvW($CommandLine, [ref]$argCount)
    if ($argPtr -eq [IntPtr]::Zero -or $argCount -le 0) { return }
    try {
        for ($i = 0; $i -lt $argCount; $i++) {
            $itemPtr = [Runtime.InteropServices.Marshal]::ReadIntPtr($argPtr, $i * [IntPtr]::Size)
            [Runtime.InteropServices.Marshal]::PtrToStringUni($itemPtr)
        }
    }
    finally {
        [void][Win32.CommandLineNative]::LocalFree($argPtr)
    }
}

function Get-ScriptArgument {
    param(
        [string]$CommandLine,
        [int]$StartIndex = 0
    )

    $argList = @(ConvertTo-ArgumentList -CommandLine $CommandLine)
    for ($i = $StartIndex; $i -lt $argList.Count; $i++) {
        $candidate = $argList[$i]
        if ([string]::IsNullOrWhiteSpace($candidate)) { continue }
        if ($candidate.StartsWith('/')) { continue }
        return $candidate.Trim()
    }
    return $null
}

function Resolve-ScriptPath {
    param([string]$Argument)

    if ([string]::IsNullOrWhiteSpace($Argument)) { return $null }
    if (-not [IO.Path]::IsPathRooted($Argument)) { return $null }
    try {
        return [IO.Path]::GetFullPath($Argument)
    }
    catch {
        return $null
    }
}

function Test-SamePath {
    param([string]$PathA, [string]$PathB)

    if ([string]::IsNullOrWhiteSpace($PathA) -or [string]::IsNullOrWhiteSpace($PathB)) { return $false }
    return [string]::Equals($PathA, $PathB, [StringComparison]::OrdinalIgnoreCase)
}

function Get-PromptPadInstances {
    param(
        [Parameter(Mandatory)][string]$AuthorizedPath,
        [string[]]$LegacyPaths = @()
    )

    $normalizedLegacy = @($LegacyPaths | ForEach-Object { Resolve-ScriptPath -Argument $_ } | Where-Object { $_ })
    $result = New-Object System.Collections.Generic.List[object]

    foreach ($proc in @(Get-CimInstance Win32_Process -Filter "Name LIKE 'AutoHotkey%'" -ErrorAction SilentlyContinue)) {
        if ([string]::IsNullOrWhiteSpace($proc.CommandLine)) { continue }

        $resolved = Resolve-ScriptPath -Argument (Get-ScriptArgument -CommandLine $proc.CommandLine -StartIndex 1)
        if (-not $resolved) { continue }

        if (Test-SamePath -PathA $resolved -PathB $AuthorizedPath) {
            $result.Add([pscustomobject]@{
                ProcessId   = [int]$proc.ProcessId
                Kind        = 'AUTHORIZED'
                ScriptPath  = $resolved
                CommandLine = $proc.CommandLine
            })
            continue
        }

        $legacyMatch = @($normalizedLegacy | Where-Object { Test-SamePath -PathA $resolved -PathB $_ })
        if ($legacyMatch.Count -gt 0) {
            $result.Add([pscustomobject]@{
                ProcessId   = [int]$proc.ProcessId
                Kind        = 'LEGACY'
                ScriptPath  = $resolved
                CommandLine = $proc.CommandLine
            })
        }
    }

    return $result
}

function Resolve-AutoHotkeyExecutable {
    param([object[]]$Instances = @())

    foreach ($proc in $Instances) {
        if ([string]::IsNullOrWhiteSpace($proc.CommandLine)) { continue }
        $exeArgument = Get-ScriptArgument -CommandLine $proc.CommandLine -StartIndex 0
        if ($exeArgument -and $exeArgument -match 'AutoHotkey' -and (Test-Path -LiteralPath $exeArgument -PathType Leaf)) {
            return $exeArgument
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

function Get-ModesFromSkill {
    param([string]$Path)
    $raw = Get-Content -LiteralPath $Path -Raw -Encoding UTF8
    # Accept both the plain mode table and a backticked one; only ALL-CAPS mode names match.
    [regex]::Matches($raw, '(?m)^\|\s*`?([A-Z][A-Z0-9.]*)`?\s*\|') |
        ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
}

function Get-ModesFromAhk {
    param([string]$Path)
    $raw = Get-Content -LiteralPath $Path -Raw -Encoding UTF8
    [regex]::Matches($raw, '\$workflows mode=([A-Z][A-Z0-9.]*)') |
        ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
}

if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
    throw "Script AHK nao encontrado: $scriptPath"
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

$instances = @(Get-PromptPadInstances -AuthorizedPath $authorizedScriptPath -LegacyPaths $legacyScriptPaths)

if ($ListOnly) {
    $exe = Resolve-AutoHotkeyExecutable -Instances $instances
    if (-not $exe) {
        throw 'AutoHotkey v2 nao encontrado. Instale o AutoHotkey v2 e rode de novo.'
    }
    Write-Host ("EXE;{0}" -f $exe)
    foreach ($proc in $instances) {
        Write-Host ("INSTANCE;PID={0};KIND={1};SCRIPT={2}" -f $proc.ProcessId, $proc.Kind, $proc.ScriptPath)
    }
    exit 0
}

$exe = Resolve-AutoHotkeyExecutable -Instances $instances
if (-not $exe) {
    throw 'AutoHotkey v2 nao encontrado. Instale o AutoHotkey v2 e rode de novo.'
}

$startupDir = [Environment]::GetFolderPath('Startup')
if (Test-Path -LiteralPath $startupDir) {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($link in @(Get-ChildItem -LiteralPath $startupDir -Filter '*.lnk' -ErrorAction SilentlyContinue)) {
        $shortcut = $shell.CreateShortcut($link.FullName)
        if ($shortcut.TargetPath -notmatch 'AutoHotkey') { continue }

        $shortcutScript = Resolve-ScriptPath -Argument (Get-ScriptArgument -CommandLine $shortcut.Arguments)
        if (-not $shortcutScript) { continue }

        $isAuthorized = Test-SamePath -PathA $shortcutScript -PathB $authorizedScriptPath
        $isLegacy = @($legacyScriptPaths | ForEach-Object { Resolve-ScriptPath -Argument $_ } |
            Where-Object { Test-SamePath -PathA $shortcutScript -PathB $_ }).Count -gt 0
        if (-not ($isAuthorized -or $isLegacy)) { continue }

        $shortcut.TargetPath = $exe
        $shortcut.Arguments = '"' + $authorizedScriptPath + '"'
        $shortcut.WorkingDirectory = $PSScriptRoot
        $shortcut.Save()
        Write-Host ("Atalho de Startup atualizado: {0}" -f $link.Name)
    }
}

foreach ($proc in $instances) {
    Write-Host ("Encerrando instancia ({0}): PID {1} -> {2}" -f $proc.Kind, $proc.ProcessId, $proc.ScriptPath)
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
}

$killDeadline = (Get-Date).AddSeconds(5)
while ((Get-Date) -lt $killDeadline) {
    if (@($instances | Where-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }).Count -eq 0) { break }
    Start-Sleep -Milliseconds 200
}

$stubborn = @($instances | Where-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue })
if ($stubborn.Count -gt 0) {
    throw ("Nao foi possivel encerrar as instancias antigas: PID {0}" -f (($stubborn | ForEach-Object { $_.ProcessId }) -join ', '))
}

$started = Start-Process -FilePath $exe -ArgumentList ('"' + $authorizedScriptPath + '"') -PassThru

$confirmDeadline = (Get-Date).AddSeconds(10)
$running = @()
do {
    Start-Sleep -Milliseconds 250
    $running = @(Get-PromptPadInstances -AuthorizedPath $authorizedScriptPath | Where-Object { $_.Kind -eq 'AUTHORIZED' })
} while ($running.Count -eq 0 -and (Get-Date) -lt $confirmDeadline)

if ($running.Count -eq 0) {
    throw 'O script nao ficou ativo apos a recarga (nenhuma instancia com o caminho autorizado exato).'
}

if ($started) {
    Write-Host ("Nova instancia iniciada pelo reload: PID {0}" -f $started.Id)
}
Write-Host ("Prompt Pad ativo: PID {0} -> {1}" -f (($running | ForEach-Object { $_.ProcessId }) -join ', '), $authorizedScriptPath)
