#Requires -Version 5.1
<#
.SYNOPSIS
  Integra somente o Hermes Agent ao sistema workflows deste repositorio, consumindo a
  distribuicao validada de skills (default %USERPROFILE%\.agents\skills) em vez do
  diretorio do repositorio.
.DESCRIPTION
  Helper pequeno e idempotente, desacoplado do instalador global (scripts\install.ps1):
  nao toca o Codex. O config.yaml do Hermes e sempre escrito pelo mecanismo
  oficial (`hermes config set`, round-trip ruamel: comentarios, ordem e estilo flow
  preservados); nenhum parser caseiro de YAML. A leitura usa a saida estruturada oficial
  `hermes config get <chave> --json` com ConvertFrom-Json, e a saida do CLI e decodificada
  como UTF-8 -- sem isso o PowerShell 5.1 usa o codepage OEM e um caminho com acento seria
  corrompido ao regravar uma lista existente. Backup verificado por origem `hermes` antes
  de qualquer edicao e validacao offline ao final.

  Ajustes aplicados:
    - skills.external_dirs       entradas existentes preservadas; a raiz da distribuicao
      e a unica origem do kit (a entrada do repositorio e removida se existir)
    - hermes skills untrust      <RepoRoot> (o repositorio deixa de carregar skills)
    - skills.write_approval      = true (toda escrita de skill passa a ser staged)
    - mcp_servers.codegraph      (command/args/timeout/connect_timeout/enabled)
    - platform_toolsets.cli     += mcp-codegraph (snippet oficial do CodeGraph, aplicado
      sem usar `codegraph install`, que insere um `cli:` duplicado no nosso flow style)

  As raizes sao parametrizaveis (-HermesHome, -RepoRoot, -BackupRoot, -DistributionRoot,
  -HermesExe) para execucao isolada em diretorios temporarios sem tocar o HOME real.
.PARAMETER HermesHome
  Home do Hermes (default: $env:HERMES_HOME quando definido, senao %LOCALAPPDATA%\hermes).
.PARAMETER HermesExe
  Executavel do Hermes (default: `hermes` resolvido no PATH). Usado somente como CLI.
.PARAMETER RepoRoot
  Raiz deste repositorio (default: diretorio pai de scripts\). Entradas de skills dentro
  dela sao removidas de skills.external_dirs/trusted_project_dirs.
.PARAMETER BackupRoot
  Raiz dos backups (default: $HOME\.workflows-backups), layout <timestamp>\hermes\...
.PARAMETER DistributionRoot
  Raiz da distribuicao validada de skills que o Hermes consome
  (default: %USERPROFILE%\.agents\skills).
.PARAMETER SkipTrust
  Nao harmoniza o trust do repositorio: a confianca do repo em
  skills.trusted_project_dirs nao e removida.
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
    [string]$DistributionRoot,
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
$script:planExternalDirs = $null
$script:planWriteApproval = $false
$script:planMcp = $null
$script:planCliToolsets = $null
$script:planUntrust = @()

if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
if (-not $HermesHome) {
    if ($env:HERMES_HOME) { $HermesHome = $env:HERMES_HOME; $script:homeFromEnv = $true }
    else { $HermesHome = Join-Path $env:LOCALAPPDATA 'hermes' }
}
if (-not $BackupRoot) { $BackupRoot = Join-Path $HOME '.workflows-backups' }
if (-not $DistributionRoot) {
    if ($env:USERPROFILE) { $DistributionRoot = Join-Path $env:USERPROFILE '.agents\skills' }
    else { $DistributionRoot = Join-Path $HOME '.agents\skills' }
}
if (-not $HermesExe) {
    $command = Get-Command hermes -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) {
        if ($command.Path) { $HermesExe = $command.Path } else { $HermesExe = $command.Source }
    }
}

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

# Verdadeiro quando a entrada de lista aponta para dentro do repositorio (a origem que
# esta entrega remove). Entrada vazia/invalida nao derruba o helper.
function Test-RepoEntry {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { return $false }
    if (-not $script:repoRootFull) { return $false }
    try { return (Test-PathInside -Path $Path -Root $script:repoRootFull) } catch { return $false }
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
    # exit code observaveis sem transformar mensagem esperada em excecao. A saida do
    # CLI e UTF-8: com o codepage OEM do console o PowerShell 5.1 decodifica errado e
    # corrompe acentos; stdout e stderr sao separados por tipo para que a leitura JSON
    # nunca receba texto de diagnostico junto.
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $previousOutputEncoding = $null
    $stdoutLines = @()
    $stderrLines = @()
    $code = $null
    try {
        try {
            $previousOutputEncoding = [Console]::OutputEncoding
            [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        } catch {
            $previousOutputEncoding = $null
        }
        $merged = & $HermesExe @Arguments 2>&1
        $code = $LASTEXITCODE
        foreach ($item in @($merged)) {
            if ($item -is [System.Management.Automation.ErrorRecord]) { $stderrLines += $item.ToString() }
            else { $stdoutLines += [string]$item }
        }
    } finally {
        if ($null -ne $previousOutputEncoding) {
            try { [Console]::OutputEncoding = $previousOutputEncoding } catch { }
        }
        $ErrorActionPreference = $previousErrorAction
        if ($null -ne $script:envHomeBefore) { $env:HERMES_HOME = $script:envHomeBefore }
        else { Remove-Item Env:HERMES_HOME -ErrorAction SilentlyContinue }
    }
    $stdout = ($stdoutLines | Out-String)
    $stderr = ($stderrLines -join "`n")
    return [pscustomobject]@{
        Output   = ($stdout + $stderr)
        StdOut   = $stdout
        StdErr   = $stderr
        ExitCode = $code
    }
}

# Leitura estruturada oficial: `hermes config get <chave> --json` + ConvertFrom-Json.
# Nunca reinterpreta o dump YAML por linhas -- um caminho citado/escapado nao passa por
# heuristica nenhuma antes de ser comparado ou regravado. Chave ausente devolve $null
# (o CLI sai != 0 com "Config key not set" no stderr).
function Get-HermesSetting {
    param([string]$Key)
    $run = Invoke-HermesCli -Arguments @('config', 'get', $Key, '--json')
    $stdout = (($run.StdOut -replace "`r`n", "`n").Trim()).TrimStart([char]0xFEFF)
    $stderrText = (($run.StdErr -replace "`r`n", "`n").Trim())
    if ($run.ExitCode -ne 0) {
        if ($stdout -ne '') { throw "hermes config get $Key --json saiu com codigo $($run.ExitCode) e saida inesperada: $stdout" }
        if ($stderrText -match 'Config key not set') { return $null }
        if ($stderrText -eq '') { return $null }
        throw "hermes config get $Key --json falhou: $stderrText"
    }
    if ($stdout -eq '' -or $stdout -ieq 'null') { return $null }
    try {
        return ($stdout | ConvertFrom-Json)
    } catch {
        throw "hermes config get $Key --json devolveu JSON invalido: $stdout"
    }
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
    if (-not [IO.Path]::IsPathRooted($DistributionRoot)) { throw "DistributionRoot nao absoluto: $DistributionRoot" }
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
    # A distribuicao de skills e a origem que o Hermes consome: precisa existir, com as
    # tres skills do kit, e nao pode ser o proprio repositorio (seria contraditorio).
    $script:distributionRootFull = Get-NormalizedPath $DistributionRoot
    if (Test-PathInside -Path $script:distributionRootFull -Root $script:repoRootFull) {
        throw "DistributionRoot nao pode ser igual a nem estar dentro de RepoRoot: $DistributionRoot / $RepoRoot"
    }
    if (-not (Test-Path -LiteralPath $script:distributionRootFull -PathType Container)) {
        throw "Distribuicao de skills ausente: $DistributionRoot (use -DistributionRoot)"
    }
    foreach ($name in @('workflows', 'codegraph', 'evidence-first')) {
        $skillMd = Join-Path (Join-Path $script:distributionRootFull $name) 'SKILL.md'
        if (-not (Test-Path -LiteralPath $skillMd -PathType Leaf)) {
            throw "Skill ausente na distribuicao: $skillMd"
        }
    }
    if (-not $HermesExe -or -not (Test-Path -LiteralPath $HermesExe -PathType Leaf)) {
        throw "Executavel do Hermes nao encontrado: $HermesExe (use -HermesExe)"
    }
    $pathProbe = Invoke-HermesCli -Arguments @('config', 'path')
    if ($pathProbe.ExitCode -ne 0) { throw "hermes config path falhou: $($pathProbe.Output.Trim())" }
    $reported = ($pathProbe.StdOut -replace "`r`n", "`n").Trim()
    if (-not (Test-SamePath -PathA $reported -PathB $configPath)) {
        throw "O Hermes nao esta apontando para o config.yaml esperado. Esperado: $configPath; reportado: $reported"
    }
}

function Invoke-InstallHermes {
    Write-Host "== hermes install =="
    Write-Host ("Repo:       {0}" -f $script:repoRootFull)
    Write-Host ("Distrib.:   {0}" -f $script:distributionRootFull)
    Write-Host ("Hermes:     {0}" -f $script:hermesHomeFull)
    Write-Host ("Backup:     {0}" -f (Get-NormalizedPath $BackupRoot))
    Write-Host ("Executavel: {0}" -f $HermesExe)

    $configPath = Join-Path $script:hermesHomeFull 'config.yaml'

    # Origem das skills: entradas existentes sao preservadas; qualquer entrada dentro do
    # repositorio sai e a raiz da distribuicao entra (comparacao por caminho normalizado,
    # entao a segunda execucao nao reescreve nada). @() forca contexto de array: um
    # retorno de funcao com UM item vira escalar no PowerShell e a comparacao indexada
    # passaria a indexar caracteres.
    $externalDirs = @(ConvertTo-SettingList (Get-HermesSetting 'skills.external_dirs'))
    $desiredExternal = [System.Collections.Generic.List[string]]::new()
    $removedRepoEntries = [System.Collections.Generic.List[string]]::new()
    $distPresent = $false
    foreach ($entry in $externalDirs) {
        if (Test-RepoEntry -Path $entry) { $removedRepoEntries.Add($entry); continue }
        if (Test-SamePath -PathA $entry -PathB $script:distributionRootFull) {
            if ($distPresent) { continue }
            $distPresent = $true
        }
        $desiredExternal.Add($entry)
    }
    if (-not $distPresent) { $desiredExternal.Add($script:distributionRootFull) }
    $externalUnchanged = ($externalDirs.Count -eq $desiredExternal.Count)
    if ($externalUnchanged) {
        for ($i = 0; $i -lt $externalDirs.Count; $i++) {
            if (-not (Test-SamePath -PathA $externalDirs[$i] -PathB $desiredExternal[$i])) { $externalUnchanged = $false; break }
        }
    }
    if ($externalUnchanged) {
        $script:planExternalDirs = $null
    } else {
        foreach ($entry in $removedRepoEntries) {
            Add-Change ("skills.external_dirs -= {0} (origem do repositorio)" -f $entry)
        }
        if (-not $distPresent) {
            Add-Change ("skills.external_dirs += {0} (distribuicao validada)" -f $script:distributionRootFull)
        }
        if ($removedRepoEntries.Count -eq 0 -and $distPresent) {
            Add-Change 'skills.external_dirs normalizado (entradas duplicadas)'
        }
        $script:planExternalDirs = ConvertTo-YamlStringList @($desiredExternal)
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

    # O repositorio nao carrega mais skills: revoga a confianca se ela existir, pelo
    # comando oficial (`hermes skills untrust`).
    if (-not $SkipTrust) {
        $trusted = @(ConvertTo-SettingList (Get-HermesSetting 'skills.trusted_project_dirs'))
        $script:planUntrust = @($trusted | Where-Object { Test-RepoEntry -Path $_ })
        foreach ($entry in $script:planUntrust) {
            Add-Change ("hermes skills untrust {0} (o repositorio deixa de carregar skills)" -f $entry)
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

        $cliToolsets = @(ConvertTo-SettingList (Get-HermesSetting 'platform_toolsets.cli'))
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
        Write-Host 'Nada a fazer; Hermes ja configurado para esta distribuicao de skills.'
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
        foreach ($entry in $script:planUntrust) {
            $untrustRun = Invoke-HermesCli -Arguments @('skills', 'untrust', $entry)
            if ($untrustRun.ExitCode -ne 0) { throw "hermes skills untrust falhou para <$entry>: $($untrustRun.Output.Trim())" }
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
    Write-Host 'Validacao OK (somente Hermes; Codex intocado; sem push; sem reinstall).'
    Write-Host 'Nota: skills exigem sessao nova do Hermes; MCP exige reinicio do backend (nunca matar processos com trabalho em andamento).'
}

function Write-Validation {
    $externalDirs = @(ConvertTo-SettingList (Get-HermesSetting 'skills.external_dirs'))
    if (-not (Test-ListContainsPath -Items $externalDirs -Path $script:distributionRootFull)) {
        Add-Problem "skills.external_dirs nao contem a distribuicao de skills $($script:distributionRootFull)"
    }
    $repoInExternal = @($externalDirs | Where-Object { Test-RepoEntry -Path $_ })
    if ($repoInExternal.Count -gt 0) {
        Add-Problem ("skills.external_dirs ainda aponta para o repositorio: {0}" -f ($repoInExternal -join ', '))
    }
    if (-not $SkipWriteApproval) {
        if ((Get-HermesSetting 'skills.write_approval') -ne $true) { Add-Problem 'skills.write_approval nao esta true' }
    } else {
        Add-Note 'skills.write_approval nao verificada (-SkipWriteApproval)'
    }
    if (-not $SkipTrust) {
        $trusted = @(ConvertTo-SettingList (Get-HermesSetting 'skills.trusted_project_dirs'))
        $repoTrusted = @($trusted | Where-Object { Test-RepoEntry -Path $_ })
        if ($repoTrusted.Count -gt 0) {
            Add-Problem ("skills.trusted_project_dirs ainda contem o repositorio: {0}" -f ($repoTrusted -join ', '))
        }
    } else {
        Add-Note 'trust do repositorio nao harmonizado (-SkipTrust)'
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
        $cliToolsets = @(ConvertTo-SettingList (Get-HermesSetting 'platform_toolsets.cli'))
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

# Sem guarda de dot-source o bloco acima rodaria em qualquer inclusao do arquivo;
# os irmaos (install.ps1, sync-delivery.ps1, install-git-hooks.ps1) so executam
# como script, e este helper segue a mesma convencao.
if ($MyInvocation.InvocationName -ne '.') {
    Assert-Preflight
    Invoke-InstallHermes
}
