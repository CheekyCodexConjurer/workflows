#Requires -Version 5.1
<#
.SYNOPSIS
  Integra somente o Hermes Agent ao sistema workflows deste repositorio.
.DESCRIPTION
  Helper pequeno e idempotente, desacoplado do instalador global (scripts\install.ps1):
  nao toca Codex nem OpenCode. O config.yaml do Hermes e sempre escrito pelo mecanismo
  oficial (`hermes config set`, round-trip ruamel: comentarios, ordem e estilo flow
  preservados); nenhum parser caseiro de YAML. Backup verificado por origem `hermes`
  antes de qualquer edicao e validacao offline ao final.

  Ajustes aplicados:
    - skills.external_dirs       += <RepoRoot>\.agents\skills (merge, preserva entradas)
    - hermes skills trust         <RepoRoot> (skills do projeto, confianca restrita ao repo)
    - skills.write_approval       = true (toda escrita de skill passa a ser staged)
    - mcp_servers.codegraph       (command/args/timeout/connect_timeout/enabled)
    - platform_toolsets.cli      += mcp-codegraph (snippet oficial do CodeGraph, aplicado
      sem usar `codegraph install`, que insere um `cli:` duplicado no nosso flow style)

  As raizes sao parametrizaveis (-HermesHome, -RepoRoot, -BackupRoot, -HermesExe) para
  execucao isolada em diretorios temporarios sem tocar o HOME real.
.PARAMETER HermesHome
  Home do Hermes (default: $env:HERMES_HOME quando definido, senao %LOCALAPPDATA%\hermes).
.PARAMETER HermesExe
  Executavel do Hermes (default: `hermes` resolvido no PATH). Usado somente como CLI.
.PARAMETER RepoRoot
  Raiz deste repositorio (default: diretorio pai de scripts\).
.PARAMETER BackupRoot
  Raiz dos backups (default: $HOME\.workflows-backups), layout <timestamp>\hermes\...
.PARAMETER SkipTrust
  Nao confia nas skills do projeto (`hermes skills trust`).
.PARAMETER SkipMcp
  Nao configura o servidor MCP do CodeGraph nem o toolset mcp-codegraph.
.PARAMETER SkipWriteApproval
  Nao liga o staging de escrita de skills (skills.write_approval).
#>
[CmdletBinding()]
param(
    [string]$HermesHome,
    [string]$HermesExe,
    [string]$RepoRoot,
    [string]$BackupRoot,
    [switch]$SkipTrust,
    [switch]$SkipMcp,
    [switch]$SkipWriteApproval
)

$ErrorActionPreference = 'Stop'

$script:changes   = [System.Collections.Generic.List[string]]::new()
$script:notes     = [System.Collections.Generic.List[string]]::new()
$script:problems  = [System.Collections.Generic.List[string]]::new()
$script:usedBackup = $false
$script:backupDir = $null
$script:envHomeBefore = $env:HERMES_HOME
$script:homeFromEnv = $false

if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
if (-not $HermesHome) {
    if ($env:HERMES_HOME) { $HermesHome = $env:HERMES_HOME; $script:homeFromEnv = $true }
    else { $HermesHome = Join-Path $env:LOCALAPPDATA 'hermes' }
}
if (-not $BackupRoot) { $BackupRoot = Join-Path $HOME '.workflows-backups' }
if (-not $HermesExe) {
    $command = Get-Command hermes -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) {
        if ($command.Path) { $HermesExe = $command.Path } else { $HermesExe = $command.Source }
    }
}

$repoSkillsRel = '.agents\skills'

function Add-Change { param([string]$Message) $script:changes.Add($Message) }
function Add-Note { param([string]$Message) $script:notes.Add($Message) }
function Add-Problem { param([string]$Message) $script:problems.Add($Message) }

function Get-NormalizedPath {
    param([string]$Path)
    return [IO.Path]::GetFullPath($Path).TrimEnd('\')
}

function Test-SamePath {
    param([string]$PathA, [string]$PathB)
    if ([string]::IsNullOrWhiteSpace($PathA) -or [string]::IsNullOrWhiteSpace($PathB)) { return $false }
    try {
        return (Get-NormalizedPath $PathA).Equals((Get-NormalizedPath $PathB), [StringComparison]::OrdinalIgnoreCase)
    } catch {
        return $PathA.TrimEnd('\').Equals($PathB.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)
    }
}

# Verdadeiro quando $Path esta dentro de $Root (ou e igual), case-insensitive.
function Test-PathInside {
    param([string]$Path, [string]$Root)
    $p = Get-NormalizedPath $Path
    $r = Get-NormalizedPath $Root
    if ($p.Equals($r, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    return $p.StartsWith($r + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)
}

# O CLI imprime valores no formato do dump YAML: itens que precisam de quoting
# saem com aspas externas. Remover o par antes de comparar evita reescrever a
# chave a toa (o path pode conter ': ' ou ' #' e vir citado).
function Remove-YamlQuotes {
    param([string]$Value)
    if ($null -eq $Value -or $Value.Length -lt 2) { return $Value }
    $first = $Value[0]
    $last = $Value[$Value.Length - 1]
    if ($first -eq "'" -and $last -eq "'") { return ($Value.Substring(1, $Value.Length - 2) -replace "''", "'") }
    if ($first -eq '"' -and $last -eq '"') { return $Value.Substring(1, $Value.Length - 2) }
    return $Value
}

function Get-SafeBackupLeaf {
    param([string]$FullPath)
    $leaf = ($FullPath -replace '^[A-Za-z]:', '') -replace '[\\/:*?"<>|]', '_'
    $leaf = $leaf.Trim('_')
    if ($leaf.Length -gt 120) { $leaf = $leaf.Substring(0, 120) }
    $sha = [System.Security.Cryptography.SHA1]::Create()
    try {
        $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($FullPath))
    } finally {
        $sha.Dispose()
    }
    $hex = ([BitConverter]::ToString($bytes) -replace '-', '').Substring(0, 8).ToLowerInvariant()
    return "_abs_${leaf}_$hex"
}

function Get-BackupRelativePath {
    param([string]$FullPath)
    $root = Get-NormalizedPath $HermesHome
    if ($FullPath.Equals($root, [StringComparison]::OrdinalIgnoreCase)) {
        return (Join-Path 'hermes' (Split-Path -Leaf $FullPath))
    }
    $prefix = $root + '\'
    if ($FullPath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        $relative = $FullPath.Substring($prefix.Length)
        if ($relative -notmatch '(^|\\)\.\.(\\|$)') { return (Join-Path 'hermes' $relative) }
    }
    return (Get-SafeBackupLeaf -FullPath $FullPath)
}

function Backup-Path {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    if (-not $script:backupDir) {
        $suffix = [guid]::NewGuid().ToString('N').Substring(0, 4)
        $script:backupDir = Join-Path $BackupRoot ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + $suffix)
    }
    $full = Get-NormalizedPath $Path
    $target = Join-Path $script:backupDir (Get-BackupRelativePath -FullPath $full)
    $backupFull = (Get-NormalizedPath $script:backupDir) + '\'
    if (-not (Get-NormalizedPath $target).StartsWith($backupFull, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Caminho de backup fora da raiz de backup: $target"
    }
    if (Test-Path -LiteralPath $target) {
        if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash) { return }
        throw "Colisao de backup (destino existente com conteudo diferente): $target"
    }
    $parent = Split-Path -Parent $target
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Force -Path $parent | Out-Null
    }
    Copy-Item -LiteralPath $Path -Destination $target -Force
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash) {
        throw "Backup nao pode ser verificado: $Path"
    }
    $script:usedBackup = $true
}

function Invoke-HermesCli {
    param([string[]]$Arguments)
    $env:HERMES_HOME = Get-NormalizedPath $HermesHome
    # stderr de comando nativo com 2>&1 vira ErrorRecord no pipeline; com Stop isso
    # aborta a execucao. Reduzir para Continue durante a chamada mantem o texto e o
    # exit code observaveis sem transformar mensagem esperada em excecao.
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $HermesExe @Arguments 2>&1 | Out-String
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorAction
        if ($null -ne $script:envHomeBefore) { $env:HERMES_HOME = $script:envHomeBefore }
        else { Remove-Item Env:HERMES_HOME -ErrorAction SilentlyContinue }
    }
    return [pscustomobject]@{ Output = $output; ExitCode = $code }
}

function Get-HermesSetting {
    param([string]$Key)
    $run = Invoke-HermesCli -Arguments @('config', 'get', $Key)
    $text = ($run.Output -replace "`r`n", "`n").Trim()
    if ($text -match 'Config key not set' -or ($run.ExitCode -ne 0 -and $text -eq '')) { return $null }
    if ($run.ExitCode -ne 0) { throw "hermes config get $Key falhou: $text" }
    if ($text -eq '') { return $null }
    $lines = @($text -split "`n" | Where-Object { $_.Trim() -ne '' })
    if ($lines.Count -eq 1 -and $lines[0].Trim() -eq '[]') { return @() }
    $items = @()
    $isList = $true
    foreach ($line in $lines) {
        if ($line -match '^\s*-\s*(.*)$') { $items += $Matches[1].Trim() }
        else { $isList = $false; break }
    }
    if ($isList -and $items.Count -gt 0) {
        $normalized = @()
        foreach ($item in $items) { $normalized += (Remove-YamlQuotes $item) }
        return @($normalized)
    }
    $single = Remove-YamlQuotes $lines[0].Trim()
    if ($lines.Count -eq 1) {
        if ($single -ieq 'true') { return $true }
        if ($single -ieq 'false') { return $false }
        return $single
    }
    return $text
}

function Get-SettingComparable {
    param($Value)
    if ($null -eq $Value) { return '' }
    if ($Value -is [array]) { return (@($Value) -join ' ') }
    if ($Value -is [bool]) { return ([string]$Value).ToLowerInvariant() }
    return [string]$Value
}

function Set-HermesSetting {
    param([string]$Key, [string]$Literal)
    $run = Invoke-HermesCli -Arguments @('config', 'set', $Key, $Literal)
    if ($run.ExitCode -ne 0) { throw "hermes config set $Key falhou: $($run.Output.Trim())" }
}

function ConvertTo-YamlQuoted {
    param([string]$Value)
    return "'" + ($Value -replace "'", "''") + "'"
}

function ConvertTo-YamlStringList {
    param([string[]]$Items)
    return '[' + (($Items | ForEach-Object { ConvertTo-YamlQuoted $_ }) -join ', ') + ']'
}

function ConvertTo-SettingList {
    param($Value)
    if ($null -eq $Value) { return @() }
    if ($Value -is [array]) { return @($Value) }
    if ($Value -is [bool]) { return @([string]$Value) }
    return @([string]$Value)
}

function Test-ListContainsPath {
    param([string[]]$Items, [string]$Path)
    foreach ($item in $Items) {
        if (Test-SamePath -PathA $item -PathB $Path) { return $true }
    }
    return $false
}

function Assert-Preflight {
    $script:repoRootFull = Get-NormalizedPath $RepoRoot
    if (-not (Test-Path -LiteralPath $script:repoRootFull -PathType Container)) {
        throw "RepoRoot inexistente: $RepoRoot"
    }
    if (-not [IO.Path]::IsPathRooted($HermesHome)) { throw "HermesHome nao absoluto: $HermesHome" }
    if (-not [IO.Path]::IsPathRooted($BackupRoot)) { throw "BackupRoot nao absoluto: $BackupRoot" }
    $script:hermesHomeFull = Get-NormalizedPath $HermesHome
    # Sobreposicao perigosa: o repo nao pode conter (nem ser) o HOME do Hermes,
    # e o backup nao pode cair dentro do RepoRoot. Backup dentro do HOME e apenas
    # notado: nenhuma rotina deste helper apaga arvores.
    $backupFull = Get-NormalizedPath $BackupRoot
    if (Test-PathInside -Path $backupFull -Root $script:repoRootFull) {
        throw "BackupRoot nao pode ser igual a nem estar dentro de RepoRoot: $BackupRoot / $RepoRoot"
    }
    if (Test-PathInside -Path $script:hermesHomeFull -Root $script:repoRootFull) {
        throw "HermesHome nao pode ser igual a nem estar dentro de RepoRoot: $HermesHome / $RepoRoot"
    }
    if (Test-PathInside -Path $backupFull -Root $script:hermesHomeFull) {
        Add-Note "BackupRoot dentro do HOME do Hermes ($BackupRoot); nenhuma rotina do kit apaga o HOME."
    }
    $configPath = Join-Path $script:hermesHomeFull 'config.yaml'
    if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
        throw "config.yaml do Hermes ausente: $configPath"
    }
    $agentsPath = Join-Path $script:repoRootFull 'AGENTS.md'
    if (-not (Test-Path -LiteralPath $agentsPath -PathType Leaf)) {
        throw "AGENTS.md ausente no repositorio: $agentsPath"
    }
    $skillsRoot = Join-Path $script:repoRootFull $repoSkillsRel
    foreach ($name in @('workflows', 'codegraph', 'evidence-first')) {
        $skillMd = Join-Path (Join-Path $skillsRoot $name) 'SKILL.md'
        if (-not (Test-Path -LiteralPath $skillMd -PathType Leaf)) {
            throw "Skill ausente no repositorio: $skillMd"
        }
    }
    if (-not $HermesExe -or -not (Test-Path -LiteralPath $HermesExe -PathType Leaf)) {
        throw "Executavel do Hermes nao encontrado: $HermesExe (use -HermesExe)"
    }
    $pathProbe = Invoke-HermesCli -Arguments @('config', 'path')
    if ($pathProbe.ExitCode -ne 0) { throw "hermes config path falhou: $($pathProbe.Output.Trim())" }
    $reported = ($pathProbe.Output -replace "`r`n", "`n").Trim()
    if (-not (Test-SamePath -PathA $reported -PathB $configPath)) {
        throw "O Hermes nao esta apontando para o config.yaml esperado. Esperado: $configPath; reportado: $reported"
    }
}

function Invoke-InstallHermes {
    Write-Host "== hermes install =="
    Write-Host ("Repo:       {0}" -f $script:repoRootFull)
    Write-Host ("Hermes:     {0}" -f $script:hermesHomeFull)
    Write-Host ("Backup:     {0}" -f (Get-NormalizedPath $BackupRoot))
    Write-Host ("Executavel: {0}" -f $HermesExe)

    $configPath = Join-Path $script:hermesHomeFull 'config.yaml'
    $skillsTarget = Join-Path $script:repoRootFull $repoSkillsRel

    $externalDirs = ConvertTo-SettingList (Get-HermesSetting 'skills.external_dirs')
    if (-not (Test-ListContainsPath -Items $externalDirs -Path $skillsTarget)) {
        $desiredExternal = @($externalDirs) + $skillsTarget
        Add-Change ("skills.external_dirs += {0} (YAML oficial)" -f $skillsTarget)
        $script:planExternalDirs = ConvertTo-YamlStringList $desiredExternal
    } else {
        $script:planExternalDirs = $null
    }

    if (-not $SkipWriteApproval) {
        $approval = Get-HermesSetting 'skills.write_approval'
        if ($approval -ne $true) {
            $script:planWriteApproval = $true
            Add-Change 'skills.write_approval = true (staging de escrita de skills)'
        } else {
            $script:planWriteApproval = $false
        }
    }

    if (-not $SkipTrust) {
        $trusted = ConvertTo-SettingList (Get-HermesSetting 'skills.trusted_project_dirs')
        if (-not (Test-ListContainsPath -Items $trusted -Path $script:repoRootFull)) {
            $script:planTrust = $true
            Add-Change ("hermes skills trust {0} (skills do projeto, prioridade maxima)" -f $script:repoRootFull)
        } else {
            $script:planTrust = $false
        }
    }

    if (-not $SkipMcp) {
        $mcpDesired = [ordered]@{
            'mcp_servers.codegraph.command'         = @{ Literal = 'codegraph'; Compare = 'codegraph' }
            'mcp_servers.codegraph.args'            = @{ Literal = '["serve","--mcp"]'; Compare = @('serve', '--mcp') }
            'mcp_servers.codegraph.timeout'         = @{ Literal = '120'; Compare = '120' }
            'mcp_servers.codegraph.connect_timeout' = @{ Literal = '60'; Compare = '60' }
            'mcp_servers.codegraph.enabled'         = @{ Literal = 'true'; Compare = 'true' }
        }
        $script:planMcp = [System.Collections.Generic.List[object]]::new()
        foreach ($key in $mcpDesired.Keys) {
            $expected = $mcpDesired[$key].Compare
            $current = Get-HermesSetting $key
            $currentText = Get-SettingComparable $current
            $expectedText = if ($expected -is [array]) { @($expected) -join ' ' } else { [string]$expected }
            if ($currentText -cne $expectedText) {
                $script:planMcp.Add([pscustomobject]@{ Key = $key; Literal = $mcpDesired[$key].Literal })
            }
        }
        if ($script:planMcp.Count -gt 0) {
            Add-Change ("mcp_servers.codegraph ({0} ajuste(s): {1})" -f $script:planMcp.Count, (($script:planMcp | ForEach-Object { $_.Key }) -join ', '))
        }

        $cliToolsets = ConvertTo-SettingList (Get-HermesSetting 'platform_toolsets.cli')
        if ($cliToolsets.Count -eq 0) {
            $script:planCliToolsets = '["hermes-cli","mcp-codegraph"]'
            Add-Change 'platform_toolsets.cli = [hermes-cli, mcp-codegraph] (snippet oficial)'
        } elseif (@($cliToolsets | Where-Object { $_ -ceq 'mcp-codegraph' }).Count -eq 0) {
            $script:planCliToolsets = ConvertTo-YamlStringList (@($cliToolsets) + 'mcp-codegraph')
            Add-Change 'platform_toolsets.cli += mcp-codegraph (snippet oficial)'
        } else {
            $script:planCliToolsets = $null
        }
    }

    if ($script:changes.Count -eq 0) {
        Write-Host 'Nada a fazer; Hermes ja configurado para este repositorio.'
    } else {
        Backup-Path $configPath
        Write-Host 'Mudancas:'
        foreach ($change in $script:changes) { Write-Host ("  - {0}" -f $change) }

        if ($script:planExternalDirs) {
            Set-HermesSetting -Key 'skills.external_dirs' -Literal $script:planExternalDirs
        }
        if ($script:planWriteApproval) {
            Set-HermesSetting -Key 'skills.write_approval' -Literal 'true'
        }
        if ($Null -ne $script:planMcp) {
            foreach ($entry in $script:planMcp) {
                Set-HermesSetting -Key $entry.Key -Literal $entry.Literal
            }
        }
        if ($script:planCliToolsets) {
            Set-HermesSetting -Key 'platform_toolsets.cli' -Literal $script:planCliToolsets
        }
        if ($script:planTrust) {
            $trustRun = Invoke-HermesCli -Arguments @('skills', 'trust', $script:repoRootFull)
            if ($trustRun.ExitCode -ne 0) { throw "hermes skills trust falhou: $($trustRun.Output.Trim())" }
        }
        if ($script:usedBackup) { Write-Host ("Backup: {0}" -f $script:backupDir) }
    }

    Write-Validation
    if ($script:notes.Count -gt 0) {
        Write-Host 'Observacoes:'
        foreach ($note in $script:notes) { Write-Host ("  - {0}" -f $note) }
    }
    if ($script:problems.Count -gt 0) {
        Write-Host 'Validacao com problemas:'
        foreach ($problem in $script:problems) { Write-Host ("  ! {0}" -f $problem) }
        exit 1
    }
    Write-Host 'Validacao OK (somente Hermes; Codex/OpenCode intocados; sem push; sem reinstall).'
    Write-Host 'Nota: skills exigem sessao nova do Hermes; MCP exige reinicio do backend (nunca matar processos com trabalho em andamento).'
}

function Write-Validation {
    $externalDirs = ConvertTo-SettingList (Get-HermesSetting 'skills.external_dirs')
    if (-not (Test-ListContainsPath -Items $externalDirs -Path $skillsTarget)) {
        Add-Problem "skills.external_dirs nao contem $skillsTarget"
    }
    if (-not $SkipWriteApproval) {
        if ((Get-HermesSetting 'skills.write_approval') -ne $true) { Add-Problem 'skills.write_approval nao esta true' }
    } else {
        Add-Note 'skills.write_approval nao verificada (-SkipWriteApproval)'
    }
    if (-not $SkipTrust) {
        $trusted = ConvertTo-SettingList (Get-HermesSetting 'skills.trusted_project_dirs')
        if (-not (Test-ListContainsPath -Items $trusted -Path $script:repoRootFull)) {
            Add-Problem "skills.trusted_project_dirs nao contem $script:repoRootFull"
        }
    } else {
        Add-Note 'skills.trusted_project_dirs nao verificada (-SkipTrust)'
    }
    if (-not $SkipMcp) {
        $mcpChecks = @{
            'mcp_servers.codegraph.command'         = 'codegraph'
            'mcp_servers.codegraph.args'            = 'serve --mcp'
            'mcp_servers.codegraph.timeout'         = '120'
            'mcp_servers.codegraph.connect_timeout' = '60'
            'mcp_servers.codegraph.enabled'         = 'true'
        }
        foreach ($key in $mcpChecks.Keys) {
            $current = Get-HermesSetting $key
            $currentText = Get-SettingComparable $current
            if ($currentText -cne $mcpChecks[$key]) { Add-Problem "$key esperado <$($mcpChecks[$key])> obtido <$currentText>" }
        }
        $cliToolsets = ConvertTo-SettingList (Get-HermesSetting 'platform_toolsets.cli')
        if (@($cliToolsets | Where-Object { $_ -ceq 'mcp-codegraph' }).Count -eq 0 -and $cliToolsets.Count -gt 0) {
            Add-Problem 'platform_toolsets.cli nao contem mcp-codegraph'
        }
        if ($cliToolsets.Count -gt 0 -and @($cliToolsets | Where-Object { $_ -ceq 'hermes-cli' }).Count -eq 0) {
            Add-Note ("platform_toolsets.cli personalizado (sem hermes-cli): {0}" -f (@($cliToolsets) -join ', '))
        }
    } else {
        Add-Note 'MCP/CodeGraph nao verificados (-SkipMcp)'
    }
    if ($script:homeFromEnv -and -not $PSBoundParameters.ContainsKey('HermesHome')) {
        Add-Note ("HermesHome veio de `$env:HERMES_HOME ({0})." -f $script:hermesHomeFull)
    }
}

Assert-Preflight
Invoke-InstallHermes
