#Requires -Version 5.1
<#
.SYNOPSIS
  Sincroniza a versao concluida deste repositorio para os aplicativos, com backup
  verificado, conferencia do resultado e registro da versao aplicada.
.DESCRIPTION
  Script unico e idempotente. Para cada alvo:
    - skills : .agents\skills\{workflows,codegraph,evidence-first} do repositorio
               substituem as copias antigas em <DistributionRoot> (backup verificado
               antes de escrever; skills pessoais nao gerenciadas ficam intactas);
    - codex  : bloco gerenciado entre <!-- WORKFLOWS_START --> e <!-- WORKFLOWS_END -->
               em <CodexRoot>\AGENTS.md, com a linha de versao
               <!-- workflows version: <commit> <data> -->; o arquivo e criado quando
               ausente e o texto pessoal fora do bloco fica byte a byte intacto;
    - hermes : garante <DistributionRoot> em skills.external_dirs pelo mecanismo
               oficial (`hermes config set`, com $env:HERMES_HOME apontando para
               -HermesHome); nunca reinstala nem reinicia nada;
    - ahk    : recarrega a instancia autorizada do Prompt Pad via
               ahk\reload-prompt-pad.ps1 somente quando o pad ja esta rodando;
               se nao estiver, pula e reporta.

  A versao aplicada e gravada em <DistributionRoot>\version.json, no formato
  {commit, date, skills:{nome:sha256}, targets:{...}}; commit e a saida curta de
  `git rev-parse --short HEAD`, date e a data do proprio commit e cada sha256 e o
  hash do conteudo da skill no repositorio (manifesto ordenado de caminho relativo
  e hash de cada arquivo).

  Falha em um alvo nao impede os outros: o resultado e reportado por alvo e a
  saida e diferente de 0 quando algo ficou pendente. Este script nunca mata
  processos e nunca reinicia aplicativos; no maximo informa que o Hermes exige
  conversa nova e que o Codex App pode exigir reabrir a conversa.

  Idempotencia: quando os hashes das tres skills ja batem, o bloco do Codex ja
  esta na versao atual, o version.json esta gravado e o skills.external_dirs do
  Hermes ja contem a distribuicao, nada e escrito (nem backup novo) e a execucao
  termina com 'Nada a fazer'. Com -DryRun o plano e impresso sem nenhuma escrita.

  Todas as raizes sao parametrizaveis para execucao isolada em diretorios
  temporarios sem tocar o HOME real; -RepoRoot deve apontar para um repositorio
  git com ao menos um commit (a versao e derivada de HEAD).
.PARAMETER RepoRoot
  Raiz do repositorio (default: diretorio pai de scripts\).
.PARAMETER DistributionRoot
  Raiz das skills globais (default: %USERPROFILE%\.agents\skills).
.PARAMETER CodexRoot
  Raiz de configuracao do Codex (default: %USERPROFILE%\.codex).
.PARAMETER HermesHome
  Home do Hermes (default: $env:HERMES_HOME quando definido, senao %LOCALAPPDATA%\hermes).
.PARAMETER BackupRoot
  Raiz dos backups (default: %USERPROFILE%\.workflows-backups), layout
  <timestamp-id>\<origem>\... com origens skills, codex e hermes.
.PARAMETER SkipHermes
  Nao mexe no Hermes (nem le nem escreve o config.yaml).
.PARAMETER SkipCodex
  Nao toca o bloco gerenciado do AGENTS.md do Codex.
.PARAMETER SkipAhk
  Nao recarrega o Prompt Pad.
.PARAMETER DryRun
  Imprime o plano (e o que mudaria) sem escrever nada.
#>
[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string]$DistributionRoot,
    [string]$CodexRoot,
    [string]$HermesHome,
    [string]$BackupRoot,
    [switch]$SkipHermes,
    [switch]$SkipCodex,
    [switch]$SkipAhk,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
if (-not $DistributionRoot) { $DistributionRoot = Join-Path $HOME '.agents\skills' }
if (-not $CodexRoot) { $CodexRoot = Join-Path $HOME '.codex' }
if (-not $HermesHome) {
    if ($env:HERMES_HOME) { $HermesHome = $env:HERMES_HOME }
    else { $HermesHome = Join-Path $env:LOCALAPPDATA 'hermes' }
}
if (-not $BackupRoot) { $BackupRoot = Join-Path $HOME '.workflows-backups' }

$newSkills      = @('workflows', 'codegraph', 'evidence-first')
$workflowsBegin = '<!-- WORKFLOWS_START -->'
$workflowsEnd   = '<!-- WORKFLOWS_END -->'

$script:changes          = [System.Collections.Generic.List[string]]::new()
$script:notes            = [System.Collections.Generic.List[string]]::new()
$script:problems         = [System.Collections.Generic.List[string]]::new()
$script:backupDir        = $null
$script:usedBackup       = $false
$script:repoRootFull     = $null
$script:version          = $null
$script:skillHashes      = $null
$script:contentHash      = $null
$script:hermesExe        = $null
$script:hermesHomeBefore = $env:HERMES_HOME

function Add-Change { param([string]$Message) $script:changes.Add($Message) }
function Add-Note { param([string]$Message) $script:notes.Add($Message) }
function Add-Problem { param([string]$Message) $script:problems.Add($Message) }

function Get-NormalizedFullPath {
    param([string]$Path)
    $full = [IO.Path]::GetFullPath($Path)
    if ($full.Length -gt 3) { return $full.TrimEnd([char]'\') }
    return $full
}

# Verdadeiro quando $Path e igual a $Root ou esta dentro dele (case-insensitive).
function Test-PathInside {
    param([string]$Path, [string]$Root)
    $p = Get-NormalizedFullPath -Path $Path
    $r = Get-NormalizedFullPath -Path $Root
    if ($p.Equals($r, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    $prefix = $r
    if (-not $prefix.EndsWith('\')) { $prefix += '\' }
    return $p.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
}

# Verdadeiro quando os caminhos sao iguais ou um esta dentro do outro.
function Test-PathOverlap {
    param([string]$PathA, [string]$PathB)
    return ((Test-PathInside -Path $PathA -Root $PathB) -or (Test-PathInside -Path $PathB -Root $PathA))
}

function Read-Text {
    param([string]$Path)
    $strict = New-Object System.Text.UTF8Encoding($false, $true)
    try {
        return $strict.GetString([IO.File]::ReadAllBytes($Path))
    } catch {
        throw "Arquivo nao e UTF-8 valido: $Path"
    }
}

function Save-Text {
    param([string]$Path, [string]$Text)
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-NewLine {
    param([string]$Text)
    if ($Text -match "`r`n") { return "`r`n" }
    return "`n"
}

# Manifesto deterministico de uma arvore: linhas "<caminho relativo> <sha256>",
# caminhos com separador '/', ordenadas ordinalmente, terminadas por nova linha.
function Get-TreeManifest {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return $null }
    $base = (Resolve-Path -LiteralPath $Path).ProviderPath.TrimEnd('\')
    $entries = [System.Collections.Generic.List[object]]::new()
    foreach ($file in @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force)) {
        $relative = $file.FullName.Substring($base.Length).TrimStart('\').Replace('\', '/')
        $entries.Add([pscustomobject]@{
            Relative = $relative
            Hash     = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        })
    }
    $lines = [string[]]@($entries | ForEach-Object { "$($_.Relative) $($_.Hash)" })
    [Array]::Sort($lines, [System.StringComparer]::Ordinal)
    return (($lines -join "`n") + "`n")
}

function Get-ManifestHash {
    param([string]$Manifest)
    if ($null -eq $Manifest) { return $null }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Manifest))
    } finally {
        $sha.Dispose()
    }
    return ([BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Get-TreeHash {
    param([string]$Path)
    return (Get-ManifestHash -Manifest (Get-TreeManifest -Path $Path))
}

function Test-TreeEqual {
    param([string]$Source, [string]$Target)
    $a = Get-TreeManifest -Path $Source
    $b = Get-TreeManifest -Path $Target
    if ($null -eq $a -or $null -eq $b) { return $false }
    return ($a -ceq $b)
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

# Origem do backup: skills / codex / hermes (identifica o alvo de onde veio).
function Get-BackupRelativePath {
    param([string]$FullPath)
    $roots = @(
        [pscustomobject]@{ Label = 'skills'; Path = (Get-NormalizedFullPath -Path $DistributionRoot) },
        [pscustomobject]@{ Label = 'codex'; Path = (Get-NormalizedFullPath -Path $CodexRoot) },
        [pscustomobject]@{ Label = 'hermes'; Path = (Get-NormalizedFullPath -Path $HermesHome) }
    )
    foreach ($root in $roots) {
        if ($FullPath.Equals($root.Path, [StringComparison]::OrdinalIgnoreCase)) {
            return (Join-Path $root.Label (Split-Path -Leaf $FullPath))
        }
        $prefix = $root.Path + '\'
        if ($FullPath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
            $relative = $FullPath.Substring($prefix.Length)
            if ($relative -notmatch '(^|\\)\.\.(\\|$)') { return (Join-Path $root.Label $relative) }
        }
    }
    return (Get-SafeBackupLeaf -FullPath $FullPath)
}

function Backup-Path {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    if (-not $script:backupDir) {
        $suffix = [guid]::NewGuid().ToString('N').Substring(0, 4)
        $script:backupDir = Join-Path (Get-NormalizedFullPath -Path $BackupRoot) ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + $suffix)
    }
    $full = Get-NormalizedFullPath -Path $Path
    $target = Join-Path $script:backupDir (Get-BackupRelativePath -FullPath $full)
    $backupFull = (Get-NormalizedFullPath -Path $script:backupDir) + '\'
    if (-not (Get-NormalizedFullPath -Path $target).StartsWith($backupFull, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Caminho de backup fora da raiz de backup: $target"
    }
    if (Test-Path -LiteralPath $target) {
        if ((Test-Path -LiteralPath $Path -PathType Container) -and (Test-Path -LiteralPath $target -PathType Container)) {
            if (Test-TreeEqual -Source $Path -Target $target) { return }
        } elseif ((Test-Path -LiteralPath $Path -PathType Leaf) -and (Test-Path -LiteralPath $target -PathType Leaf)) {
            if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash) { return }
        }
        throw "Colisao de backup (destino existente com conteudo diferente): $target"
    }
    $parent = Split-Path -Parent $target
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Force -Path $parent | Out-Null
    }
    if (Test-Path -LiteralPath $Path -PathType Container) {
        Copy-Item -LiteralPath $Path -Destination $target -Recurse -Force
        if (-not (Test-TreeEqual -Source $Path -Target $target)) {
            throw "Backup nao pode ser verificado: $Path"
        }
    } else {
        Copy-Item -LiteralPath $Path -Destination $target -Force
        if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash) {
            throw "Backup nao pode ser verificado: $Path"
        }
    }
    $script:usedBackup = $true
}

function Invoke-Git {
    param([string[]]$Arguments)
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & git -C $RepoRoot @Arguments 2>&1 | Out-String
        $code = $LASTEXITCODE
    } catch {
        $output = $_.Exception.Message
        $code = -1
    } finally {
        $ErrorActionPreference = $previousErrorAction
    }
    return [pscustomobject]@{ Output = (($output -replace "`r`n", "`n").Trim()); ExitCode = $code }
}

function Get-RepoVersion {
    $head = Invoke-Git -Arguments @('rev-parse', '--short', 'HEAD')
    if ($head.ExitCode -ne 0 -or -not $head.Output) {
        throw "Nao foi possivel ler a versao ('git rev-parse --short HEAD' falhou em ${RepoRoot}): $($head.Output)"
    }
    $commit = ($head.Output -split "`n")[0].Trim()
    $when = Invoke-Git -Arguments @('log', '-1', '--format=%cs')
    if ($when.ExitCode -ne 0 -or -not $when.Output) {
        throw "Nao foi possivel ler a data do commit em ${RepoRoot}: $($when.Output)"
    }
    $date = ($when.Output -split "`n")[0].Trim()
    return [pscustomobject]@{ Commit = $commit; Date = $date }
}

function Get-SkillsHashes {
    $hashes = [ordered]@{}
    foreach ($name in $newSkills) {
        $source = Join-Path $script:repoRootFull ".agents\skills\$name"
        $manifest = Get-TreeManifest -Path $source
        if ($null -eq $manifest) { throw "Skill ausente no repositorio: $source" }
        $hashes[$name] = (Get-ManifestHash -Manifest $manifest)
    }
    return $hashes
}

function Get-CombinedContentHash {
    param($SkillHashes)
    $names = [string[]]$newSkills
    [Array]::Sort($names, [System.StringComparer]::Ordinal)
    $lines = [System.Collections.Generic.List[string]]::new()
    foreach ($name in $names) { $lines.Add("$name $($SkillHashes[$name])") }
    return (Get-ManifestHash -Manifest (($lines -join "`n") + "`n"))
}

function Get-WorkflowsSpan {
    param([string]$Text)
    $beginCount = ([regex]::Matches($Text, [regex]::Escape($workflowsBegin))).Count
    $endCount = ([regex]::Matches($Text, [regex]::Escape($workflowsEnd))).Count
    if ($beginCount -eq 0 -and $endCount -eq 0) {
        return [pscustomobject]@{ Mode = 'Append'; BeginIndex = -1; EndIndex = -1 }
    }
    if ($beginCount -eq 1 -and $endCount -eq 1) {
        $beginIndex = $Text.IndexOf($workflowsBegin, [StringComparison]::Ordinal)
        $endIndex = $Text.IndexOf($workflowsEnd, [StringComparison]::Ordinal)
        if ($endIndex -gt $beginIndex) {
            return [pscustomobject]@{ Mode = 'Replace'; BeginIndex = $beginIndex; EndIndex = $endIndex + $workflowsEnd.Length }
        }
    }
    throw "Bloco workflows incompleto, duplicado ou ambiguo (BEGIN=$beginCount, END=$endCount)"
}

# Bloco gerenciado esperado: comentario de versao + AGENTS.md do repositorio (LF).
function Get-ExpectedCodexBlock {
    param([string]$VersionText)
    $agents = Read-Text (Join-Path $script:repoRootFull 'AGENTS.md')
    $body = ($agents -replace "`r`n", "`n").TrimEnd()
    return ("<!-- workflows version: $VersionText -->`n" + $body)
}

function Get-CodexBlockState {
    param([string]$ExpectedBlock)
    $path = Join-Path (Get-NormalizedFullPath -Path $CodexRoot) 'AGENTS.md'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        return [pscustomobject]@{ State = 'Missing'; Path = $path }
    }
    $original = Read-Text $path
    $span = Get-WorkflowsSpan -Text $original
    if ($span.Mode -ne 'Replace') {
        return [pscustomobject]@{ State = 'Stale'; Path = $path }
    }
    $current = $original.Substring($span.BeginIndex, $span.EndIndex - $span.BeginIndex)
    $expected = ($workflowsBegin + "`n" + ($ExpectedBlock -replace "`r`n", "`n") + "`n" + $workflowsEnd)
    if (($current -replace "`r`n", "`n") -ceq $expected) {
        return [pscustomobject]@{ State = 'Current'; Path = $path }
    }
    return [pscustomobject]@{ State = 'Stale'; Path = $path }
}

function Sync-CodexTarget {
    param([string]$ExpectedBlock)
    $state = Get-CodexBlockState -ExpectedBlock $ExpectedBlock
    $path = $state.Path
    $blockText = ($ExpectedBlock -replace "`r`n", "`n")
    if ($state.State -eq 'Current') { return 'unchanged' }
    if ($DryRun) {
        Add-Change ("[DryRun] codex: escreveria o bloco gerenciado em {0}" -f $path)
        return 'planned'
    }
    $directory = Split-Path -Parent $path
    if ($directory -and -not (Test-Path -LiteralPath $directory)) {
        New-Item -ItemType Directory -Force -Path $directory | Out-Null
    }
    if ($state.State -eq 'Missing') {
        $nl = [Environment]::NewLine
        $content = $workflowsBegin + $nl + ($blockText -replace "`n", $nl) + $nl + $workflowsEnd + $nl
        Save-Text $path $content
        if ((Read-Text $path) -cne $content) { throw "AGENTS.md nao pode ser verificado apos a criacao: $path" }
        Add-Change ("codex: AGENTS.md criado com o bloco gerenciado: {0}" -f $path)
        Add-Note 'codex: o Codex App pode exigir reabrir a conversa para reler o AGENTS.md.'
        return 'created'
    }
    $original = Read-Text $path
    $nl = Get-NewLine -Text $original
    $span = Get-WorkflowsSpan -Text $original
    $managed = $workflowsBegin + $nl + ($blockText -replace "`n", $nl) + $nl + $workflowsEnd
    if ($span.Mode -eq 'Replace') {
        $text = $original.Substring(0, $span.BeginIndex) + $managed + $original.Substring($span.EndIndex)
    } else {
        $text = $original.TrimEnd() + $nl + $nl + $managed + $nl
    }
    if ($text -ceq $original) { return 'unchanged' }
    Backup-Path $path
    Save-Text $path $text
    if ((Read-Text $path) -cne $text) { throw "AGENTS.md nao pode ser verificado apos a escrita: $path" }
    Add-Change ("codex: bloco gerenciado atualizado em {0}" -f $path)
    Add-Note 'codex: o Codex App pode exigir reabrir a conversa para reler o AGENTS.md.'
    return 'updated'
}

function Sync-SkillsTarget {
    $root = Get-NormalizedFullPath -Path $DistributionRoot
    $result = 'unchanged'
    foreach ($name in $newSkills) {
        $source = Join-Path $script:repoRootFull ".agents\skills\$name"
        $target = Join-Path $root $name
        if (Test-TreeEqual -Source $source -Target $target) { continue }
        if ($DryRun) {
            Add-Change ("[DryRun] skills: substituiria {0} pela versao do repositorio" -f $target)
            $result = 'planned'
            continue
        }
        Backup-Path $target
        if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
        if (-not (Test-Path -LiteralPath $root)) { New-Item -ItemType Directory -Force -Path $root | Out-Null }
        Copy-Item -LiteralPath $source -Destination $target -Recurse -Force
        if (-not (Test-TreeEqual -Source $source -Target $target)) {
            throw "Copia nao pode ser verificada: $target"
        }
        Add-Change ("skills: {0} sincronizada" -f $name)
        $result = 'synced'
    }
    return $result
}

# ---- Hermes (mecanismo oficial: `hermes config get|set`) -------------------

function Invoke-HermesCli {
    param([string[]]$Arguments)
    $script:hermesExe = Get-HermesExecutable
    if (-not $script:hermesExe) {
        throw 'Executavel do Hermes nao encontrado no PATH (use -SkipHermes para pular este alvo).'
    }
    $env:HERMES_HOME = Get-NormalizedFullPath -Path $HermesHome
    # stderr de comando nativo com 2>&1 vira ErrorRecord no pipeline; com Stop isso
    # aborta a execucao. Reduzir para Continue durante a chamada mantem o texto e o
    # exit code observaveis sem transformar mensagem esperada em excecao. A saida do
    # CLI e UTF-8: com o codepage OEM do console o PowerShell 5.1 decodifica errado e
    # corrompe acentos (o caminho do config.yaml com acento vira mojibake e o alvo
    # falha; um caminho acentuado em skills.external_dirs sai corrompido ao regravar).
    # stdout e stderr sao separados por tipo para que a leitura JSON nunca receba
    # texto de diagnostico junto.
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
        $merged = & $script:hermesExe @Arguments 2>&1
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
        if ($null -ne $script:hermesHomeBefore) { $env:HERMES_HOME = $script:hermesHomeBefore }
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

function Get-HermesExecutable {
    $command = Get-Command -Name hermes -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $command) { return $null }
    if ($command.Path) { return $command.Path }
    return $command.Source
}

# Leitura estruturada oficial: `hermes config get <chave> --json` + ConvertFrom-Json.
# Nunca reinterpreta o dump YAML por linhas -- um caminho citado/escapado (acento,
# espaco, barra) nao passa por heuristica nenhuma antes de ser comparado ou regravado.
# Chave ausente devolve $null (o CLI sai != 0 com "Config key not set" no stderr).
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

function Test-SamePath {
    param([string]$PathA, [string]$PathB)
    if ([string]::IsNullOrWhiteSpace($PathA) -or [string]::IsNullOrWhiteSpace($PathB)) { return $false }
    return (Get-NormalizedFullPath -Path $PathA).Equals((Get-NormalizedFullPath -Path $PathB), [StringComparison]::OrdinalIgnoreCase)
}

function Test-ListContainsPath {
    param([string[]]$Items, [string]$Path)
    foreach ($item in $Items) {
        if (Test-SamePath -PathA $item -PathB $Path) { return $true }
    }
    return $false
}

# Estado do alvo Hermes: Current quando o skills.external_dirs ja contem a
# distribuicao; Detail explica quando o alvo nao pode nem ser avaliado.
function Get-HermesState {
    if (-not (Get-HermesExecutable)) {
        return [pscustomobject]@{ Current = $false; Detail = 'Executavel do Hermes nao encontrado no PATH (use -SkipHermes para pular este alvo).' }
    }
    $configPath = Join-Path (Get-NormalizedFullPath -Path $HermesHome) 'config.yaml'
    if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
        return [pscustomobject]@{ Current = $false; Detail = "config.yaml do Hermes ausente: $configPath" }
    }
    $pathProbe = Invoke-HermesCli -Arguments @('config', 'path')
    $reported = ($pathProbe.StdOut -replace "`r`n", "`n").Trim()
    if ($pathProbe.ExitCode -ne 0) {
        $probeDetail = (($pathProbe.StdOut + $pathProbe.StdErr) -replace "`r`n", "`n").Trim()
        return [pscustomobject]@{ Current = $false; Detail = "hermes config path falhou: $probeDetail" }
    }
    if (-not (Test-SamePath -PathA $reported -PathB $configPath)) {
        return [pscustomobject]@{ Current = $false; Detail = "o Hermes nao esta apontando para o config.yaml esperado. Esperado: $configPath; reportado: $reported" }
    }
    $external = ConvertTo-SettingList (Get-HermesSetting 'skills.external_dirs')
    if (Test-ListContainsPath -Items $external -Path $DistributionRoot) {
        return [pscustomobject]@{ Current = $true; Detail = '' }
    }
    return [pscustomobject]@{ Current = $false; Detail = '' }
}

function Sync-HermesTarget {
    $state = Get-HermesState
    if ($state.Current) { return 'unchanged' }
    if ($state.Detail) { throw $state.Detail }
    $root = Get-NormalizedFullPath -Path $DistributionRoot
    if ($DryRun) {
        Add-Change ("[DryRun] hermes: adicionaria {0} em skills.external_dirs (hermes config set)" -f $root)
        return 'planned'
    }
    $configPath = Join-Path (Get-NormalizedFullPath -Path $HermesHome) 'config.yaml'
    Backup-Path $configPath
    $external = ConvertTo-SettingList (Get-HermesSetting 'skills.external_dirs')
    if (Test-ListContainsPath -Items $external -Path $root) { $desired = @($external) }
    else { $desired = @($external) + $root }
    Set-HermesSetting -Key 'skills.external_dirs' -Literal (ConvertTo-YamlStringList $desired)
    $after = ConvertTo-SettingList (Get-HermesSetting 'skills.external_dirs')
    if (-not (Test-ListContainsPath -Items $after -Path $root)) {
        throw 'skills.external_dirs nao contem a distribuicao apos hermes config set'
    }
    # A conferencia nao se limita ao que foi adicionado: cada entrada anterior precisa
    # sobreviver a regravacao (acento, espaco e barra inclusos), senao uma corrupcao
    # silenciosa passaria como sucesso.
    foreach ($entry in @($external)) {
        if (-not (Test-ListContainsPath -Items $after -Path $entry)) {
            throw "skills.external_dirs perdeu ou corrompeu a entrada existente '$entry' apos hermes config set"
        }
    }
    Add-Change ("hermes: skills.external_dirs += {0} (mecanismo oficial)" -f $root)
    Add-Note 'hermes: skills novas valem em conversa nova do Hermes (nada e reiniciado por este script).'
    return 'updated'
}

# ---- Prompt Pad (AHK) ------------------------------------------------------

function Get-PowerShellExe {
    foreach ($name in @('powershell.exe', 'pwsh.exe')) {
        $command = Get-Command -Name $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command) {
            if ($command.Path) { return $command.Path }
            return $command.Source
        }
    }
    return (Join-Path $PSHOME 'powershell.exe')
}

function Invoke-PowerShellFile {
    param([string]$Path, [string[]]$Arguments = @())
    $exe = Get-PowerShellExe
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $exe -NoProfile -ExecutionPolicy Bypass -File $Path @Arguments 2>&1 | Out-String
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorAction
    }
    return [pscustomobject]@{ Output = $output; ExitCode = $code }
}

function Get-AhkPadState {
    $reload = Join-Path $script:repoRootFull 'ahk\reload-prompt-pad.ps1'
    if (-not (Test-Path -LiteralPath $reload -PathType Leaf)) {
        return [pscustomobject]@{ State = 'Unavailable'; Reload = $reload; Detail = "script de recarga ausente: $reload" }
    }
    $probe = Invoke-PowerShellFile -Path $reload -Arguments @('-ListOnly')
    $text = ($probe.Output -replace "`r`n", "`n")
    if ($probe.ExitCode -ne 0) {
        $lines = @($text -split "`n" | Where-Object { $_.Trim() -ne '' })
        $detail = if ($lines.Count -gt 0) { $lines[$lines.Count - 1].Trim() } else { 'saida vazia' }
        return [pscustomobject]@{ State = 'Unavailable'; Reload = $reload; Detail = $detail }
    }
    $instances = @($text -split "`n" | Where-Object { $_ -match '^INSTANCE;PID=\d+;KIND=AUTHORIZED' })
    if ($instances.Count -eq 0) {
        return [pscustomobject]@{ State = 'NotRunning'; Reload = $reload; Detail = '' }
    }
    return [pscustomobject]@{ State = 'Running'; Reload = $reload; Detail = ("{0} instancia(s) autorizada(s)" -f $instances.Count) }
}

function Sync-AhkTarget {
    $state = Get-AhkPadState
    if ($state.State -eq 'Unavailable') {
        Add-Note ("ahk: recarga pulada ({0})" -f $state.Detail)
        return 'skipped'
    }
    if ($state.State -eq 'NotRunning') {
        Add-Note 'ahk: Prompt Pad nao esta rodando; recarga pulada.'
        return 'skipped'
    }
    if ($DryRun) {
        Add-Change ("[DryRun] ahk: recarregaria a instancia autorizada do Prompt Pad ({0})" -f $state.Detail)
        return 'planned'
    }
    $run = Invoke-PowerShellFile -Path $state.Reload
    if ($run.ExitCode -ne 0) {
        throw ("recarga do Prompt Pad falhou: {0}" -f ($run.Output.Trim()))
    }
    Add-Change 'ahk: Prompt Pad recarregado'
    return 'reloaded'
}

# ---- Versao aplicada -------------------------------------------------------

function Get-VersionJson {
    param([string]$Commit, [string]$Date, $SkillHashes)
    $skillsObj = [ordered]@{}
    foreach ($name in $newSkills) { $skillsObj[$name] = $SkillHashes[$name] }
    $targetsObj = [ordered]@{
        skills = [ordered]@{ root = (Get-NormalizedFullPath -Path $DistributionRoot) }
        codex  = [ordered]@{ agents = (Get-NormalizedFullPath -Path (Join-Path (Get-NormalizedFullPath -Path $CodexRoot) 'AGENTS.md')) }
        hermes = [ordered]@{ home = (Get-NormalizedFullPath -Path $HermesHome) }
        ahk    = [ordered]@{ reload = (Get-NormalizedFullPath -Path (Join-Path $script:repoRootFull 'ahk\reload-prompt-pad.ps1')) }
    }
    $obj = [ordered]@{ commit = $Commit; date = $Date; skills = $skillsObj; targets = $targetsObj }
    $json = (ConvertTo-Json -InputObject $obj -Depth 5) -replace "`r`n", "`n"
    return ($json + "`n")
}

function Sync-VersionFile {
    param([string]$Json)
    $path = Join-Path (Get-NormalizedFullPath -Path $DistributionRoot) 'version.json'
    $current = $null
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        try { $current = ((Read-Text $path) -replace "`r`n", "`n") } catch { $current = $null }
    }
    if ($null -ne $current -and $current -ceq $Json) { return 'unchanged' }
    if ($DryRun) {
        Add-Change ("[DryRun] version.json: escreveria {0}" -f $path)
        return 'planned'
    }
    $root = Split-Path -Parent $path
    if (-not (Test-Path -LiteralPath $root)) { New-Item -ItemType Directory -Force -Path $root | Out-Null }
    Save-Text $path $Json
    if (((Read-Text $path) -replace "`r`n", "`n") -cne $Json) {
        throw "version.json nao pode ser verificado: $path"
    }
    Add-Change ("version.json gravado: {0}" -f $path)
    return 'written'
}

# ---- Preflight e orquestracao ---------------------------------------------

function Assert-Preflight {
    if (-not (Test-Path -LiteralPath $RepoRoot -PathType Container)) {
        throw "RepoRoot inexistente: $RepoRoot"
    }
    $script:repoRootFull = Get-NormalizedFullPath -Path $RepoRoot
    foreach ($root in @($DistributionRoot, $CodexRoot, $HermesHome, $BackupRoot)) {
        if ([string]::IsNullOrWhiteSpace($root)) { throw 'Raiz vazia nao permitida.' }
        if (-not [IO.Path]::IsPathRooted($root)) { throw "Raiz nao absoluta: $root" }
    }
    # Sobreposicao perigosa: falha antes de qualquer escrita (mesmas regras do
    # install.ps1: caminhos normalizados, comparacao case-insensitive).
    if (Test-PathOverlap -PathA $DistributionRoot -PathB $script:repoRootFull) {
        throw "DistributionRoot e RepoRoot nao podem ser iguais nem estar um dentro do outro: $DistributionRoot / $RepoRoot"
    }
    foreach ($nested in @($CodexRoot, $HermesHome)) {
        if (Test-PathInside -Path $nested -Root $script:repoRootFull) {
            throw "Raiz de configuracao nao pode ser igual a nem estar dentro de RepoRoot: $nested / $RepoRoot"
        }
    }
    if (Test-PathOverlap -PathA $DistributionRoot -PathB $CodexRoot) {
        throw "DistributionRoot e CodexRoot nao podem ser iguais nem estar um dentro do outro: $DistributionRoot / $CodexRoot"
    }
    if (Test-PathOverlap -PathA $DistributionRoot -PathB $HermesHome) {
        throw "DistributionRoot e HermesHome nao podem ser iguais nem estar um dentro do outro: $DistributionRoot / $HermesHome"
    }
    foreach ($protected in @($script:repoRootFull, $DistributionRoot, $CodexRoot, $HermesHome)) {
        if (Test-PathInside -Path $BackupRoot -Root $protected) {
            throw "BackupRoot nao pode ser igual a nem estar dentro de $protected : $BackupRoot"
        }
    }
    foreach ($name in $newSkills) {
        $skillMd = Join-Path $script:repoRootFull ".agents\skills\$name\SKILL.md"
        if (-not (Test-Path -LiteralPath $skillMd -PathType Leaf)) {
            throw "Skill ausente no repositorio: $skillMd"
        }
    }
    $agentsPath = Join-Path $script:repoRootFull 'AGENTS.md'
    if (-not (Test-Path -LiteralPath $agentsPath -PathType Leaf)) {
        throw "AGENTS.md ausente no repositorio: $agentsPath"
    }
    $script:version = Get-RepoVersion
    $script:skillHashes = Get-SkillsHashes
    $script:contentHash = Get-CombinedContentHash -SkillHashes $script:skillHashes
}

function Invoke-SyncDelivery {
    Assert-Preflight

    $versionText = "$($script:version.Commit) $($script:version.Date)"
    $expectedBlock = Get-ExpectedCodexBlock -VersionText $versionText
    $versionJson = Get-VersionJson -Commit $script:version.Commit -Date $script:version.Date -SkillHashes $script:skillHashes
    $distRoot = Get-NormalizedFullPath -Path $DistributionRoot
    $versionPath = Join-Path $distRoot 'version.json'

    Write-Host '== workflows sync-delivery =='
    Write-Host ("Repo:      {0}" -f $script:repoRootFull)
    Write-Host ("Versao:    {0} sha256:{1}" -f $versionText, $script:contentHash.Substring(0, 16))
    Write-Host ("Dist:      {0}" -f $distRoot)
    if ($SkipCodex) { Write-Host 'Codex:     pulado (-SkipCodex)' } else { Write-Host ("Codex:     {0}" -f (Get-NormalizedFullPath -Path $CodexRoot)) }
    if ($SkipHermes) { Write-Host 'Hermes:    pulado (-SkipHermes)' } else { Write-Host ("Hermes:    {0}" -f (Get-NormalizedFullPath -Path $HermesHome)) }
    if ($SkipAhk) { Write-Host 'Ahk:       pulado (-SkipAhk)' } else { Write-Host 'Ahk:       recarga se o Prompt Pad estiver rodando' }
    Write-Host ("Backup:    {0}" -f (Get-NormalizedFullPath -Path $BackupRoot))
    if ($DryRun) { Write-Host '[DryRun] plano somente; nada sera escrito.' }

    # Estado atual: idempotencia quando tudo ja esta aplicado.
    $skillsCurrent = $true
    foreach ($name in $newSkills) {
        $source = Join-Path $script:repoRootFull ".agents\skills\$name"
        $target = Join-Path $distRoot $name
        if (-not (Test-TreeEqual -Source $source -Target $target)) { $skillsCurrent = $false }
    }
    $codexCurrent = $true
    if (-not $SkipCodex) {
        $codexCurrent = $false
        try {
            $codexProbe = Get-CodexBlockState -ExpectedBlock $expectedBlock
            if ($codexProbe.State -eq 'Current') { $codexCurrent = $true }
        } catch {
            $codexCurrent = $false
        }
    }
    $versionCurrent = $false
    if (Test-Path -LiteralPath $versionPath -PathType Leaf) {
        try { $versionCurrent = (((Read-Text $versionPath) -replace "`r`n", "`n") -ceq $versionJson) } catch { $versionCurrent = $false }
    }
    $hermesCurrent = $true
    if (-not $SkipHermes) {
        $hermesCurrent = $false
        try {
            $probe = Get-HermesState
            if ($probe.Current) { $hermesCurrent = $true }
        } catch {
            $hermesCurrent = $false
        }
    }

    if ($skillsCurrent -and $codexCurrent -and $versionCurrent -and $hermesCurrent) {
        Write-Host ("Nada a fazer; distribuicao ja sincronizada (versao {0})." -f $versionText)
        return 0
    }

    # Aplica alvo por alvo; falha em um nao impede os outros.
    $results = [ordered]@{}
    $skillsApplied = $true
    try {
        $results['skills'] = Sync-SkillsTarget
    } catch {
        $results['skills'] = 'failed'
        $skillsApplied = $false
        Add-Problem ("skills: {0}" -f $_.Exception.Message)
    }

    if ($SkipCodex) {
        $results['codex'] = 'skipped'
        Add-Note 'codex: bloco gerenciado nao tocado (-SkipCodex).'
    } else {
        try {
            $results['codex'] = Sync-CodexTarget -ExpectedBlock $expectedBlock
        } catch {
            $results['codex'] = 'failed'
            Add-Problem ("codex: {0}" -f $_.Exception.Message)
        }
    }

    if ($SkipHermes) {
        $results['hermes'] = 'skipped'
        Add-Note 'hermes: nao tocado (-SkipHermes).'
    } else {
        try {
            $results['hermes'] = Sync-HermesTarget
        } catch {
            $results['hermes'] = 'failed'
            Add-Problem ("hermes: {0}" -f $_.Exception.Message)
        }
    }

    if ($SkipAhk) {
        $results['ahk'] = 'skipped'
        Add-Note 'ahk: recarga nao tentada (-SkipAhk).'
    } elseif ($script:changes.Count -eq 0) {
        $results['ahk'] = 'skipped'
        Add-Note 'ahk: nada aplicado nesta execucao; recarga pulada (use ahk\reload-prompt-pad.ps1 para forcar).'
    } else {
        try {
            $results['ahk'] = Sync-AhkTarget
        } catch {
            $results['ahk'] = 'failed'
            Add-Problem ("ahk: {0}" -f $_.Exception.Message)
        }
    }

    # version.json somente quando a distribuicao realmente contem a versao.
    if (-not $skillsApplied) {
        $results['version'] = 'skipped'
        Add-Problem 'version.json: nao gravado; as skills da distribuicao nao conferem com o repositorio.'
    } else {
        try {
            $results['version'] = Sync-VersionFile -Json $versionJson
        } catch {
            $results['version'] = 'failed'
            Add-Problem ("version.json: {0}" -f $_.Exception.Message)
        }
    }

    Write-Host ('Resultado por alvo: {0}' -f (($results.Keys | ForEach-Object { "{0}={1}" -f $_, $results[$_] }) -join ' '))
    if ($script:changes.Count -gt 0) {
        if ($DryRun) { Write-Host 'Mudancas planejadas (DryRun):' } else { Write-Host 'Mudancas:' }
        foreach ($change in $script:changes) { Write-Host ("  - {0}" -f $change) }
    } else {
        Write-Host 'Nenhuma mudanca necessaria nesta execucao.'
    }
    if ($script:usedBackup) { Write-Host ("Backup: {0}" -f $script:backupDir) }
    if ($script:notes.Count -gt 0) {
        Write-Host 'Observacoes:'
        foreach ($note in $script:notes) { Write-Host ("  - {0}" -f $note) }
    }
    if ($script:problems.Count -gt 0) {
        Write-Host 'Pendente (nao aplicado):'
        foreach ($problem in $script:problems) { Write-Host ("  ! {0}" -f $problem) }
        Write-Host ("Distribuicao incompleta: versao {0}; {1} alvo(s) pendente(s)." -f $versionText, $script:problems.Count)
        return 1
    }
    if ($DryRun) {
        Write-Host ("[DryRun] plano completo; nada foi escrito. Versao que seria aplicada: {0}." -f $versionText)
    } else {
        Write-Host ("Distribuicao sincronizada (versao {0})." -f $versionText)
    }
    return 0
}

if ($MyInvocation.InvocationName -ne '.') {
    exit (Invoke-SyncDelivery)
}
