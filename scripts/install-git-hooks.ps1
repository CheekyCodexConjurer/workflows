#Requires -Version 5.1
<#
.SYNOPSIS
  Instala (idempotente) o hook post-commit que dispara o sync-delivery em segundo plano.
.DESCRIPTION
  Copia o template scripts\hooks\post-commit para o hooks path efetivo do Git
  (<repo>\.git\hooks\post-commit, resolvido por `git rev-parse --git-path hooks`),
  normalizado para LF sem BOM. O hook executa scripts\sync-delivery.ps1 -SkipAhk
  em segundo plano: nunca bloqueia nem falha o commit, nunca pede interacao, e
  registra o log em .local\sync\ (ja ignorado pelo .gitignore do repositorio).

  Um post-commit alheio existente e preservado em backup verificado
  (<BackupRoot>\<timestamp-id>\git-hooks\post-commit) antes de ser substituido.
  Rodar de novo com o hook atual nao escreve nada.

  -SkipAhk no hook e deliberado: hook do Git nao e sessao interativa e a recarga
  do Prompt Pad reinicia um processo de UI; use scripts\sync-delivery.ps1 ou
  ahk\reload-prompt-pad.ps1 explicitamente quando quiser a recarga.
.PARAMETER RepoRoot
  Raiz do repositorio (default: diretorio pai de scripts\).
.PARAMETER BackupRoot
  Raiz dos backups (default: $HOME\.workflows-backups), layout
  <timestamp-id>\git-hooks\post-commit.
#>
[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string]$BackupRoot
)

$ErrorActionPreference = 'Stop'

if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
if (-not $BackupRoot) { $BackupRoot = Join-Path $HOME '.workflows-backups' }

$hookName   = 'post-commit'
$script:changes = [System.Collections.Generic.List[string]]::new()
$script:notes   = [System.Collections.Generic.List[string]]::new()

function Add-Change { param([string]$Message) $script:changes.Add($Message) }
function Add-Note { param([string]$Message) $script:notes.Add($Message) }

function Get-NormalizedFullPath {
    param([string]$Path)
    $full = [IO.Path]::GetFullPath($Path)
    if ($full.Length -gt 3) { return $full.TrimEnd([char]'\') }
    return $full
}

function Test-PathInside {
    param([string]$Path, [string]$Root)
    $p = Get-NormalizedFullPath -Path $Path
    $r = Get-NormalizedFullPath -Path $Root
    if ($p.Equals($r, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    $prefix = $r
    if (-not $prefix.EndsWith('\')) { $prefix += '\' }
    return $p.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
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

# Le um arquivo como texto tolerante (UTF-8 sem validacao estrita); $null quando
# nao for texto legivel.
function Read-LooseText {
    param([string]$Path)
    try {
        return [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)
    } catch {
        return $null
    }
}

function Save-LfText {
    param([string]$Path, [string]$Text)
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

function ConvertTo-LfText {
    param([string]$Text)
    $normalized = $Text -replace "`r`n", "`n"
    if (-not $normalized.EndsWith("`n")) { $normalized += "`n" }
    return $normalized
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

function Backup-File {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $suffix = [guid]::NewGuid().ToString('N').Substring(0, 4)
    $backupDir = Join-Path (Get-NormalizedFullPath -Path $BackupRoot) ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + $suffix)
    $target = Join-Path (Join-Path $backupDir 'git-hooks') $hookName
    $backupFull = (Get-NormalizedFullPath -Path $backupDir) + '\'
    if (-not (Get-NormalizedFullPath -Path $target).StartsWith($backupFull, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Caminho de backup fora da raiz de backup: $target"
    }
    $parent = Split-Path -Parent $target
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Force -Path $parent | Out-Null
    }
    Copy-Item -LiteralPath $Path -Destination $target -Force
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash) {
        throw "Backup nao pode ser verificado: $Path"
    }
    return $target
}

# Nao ha marcador de versao no proprio hook: o conteudo normalizado do template
# e a assinatura, comparado byte a byte para decidir a idempotencia.
function Assert-Preflight {
    if (-not (Test-Path -LiteralPath $RepoRoot -PathType Container)) {
        throw "RepoRoot inexistente: $RepoRoot"
    }
    $script:repoRootFull = Get-NormalizedFullPath -Path $RepoRoot
    if ([string]::IsNullOrWhiteSpace($BackupRoot)) { throw 'BackupRoot vazio nao permitido.' }
    if (-not [IO.Path]::IsPathRooted($BackupRoot)) { throw "BackupRoot nao absoluto: $BackupRoot" }
    if (Test-PathInside -Path $BackupRoot -Root $script:repoRootFull) {
        throw "BackupRoot nao pode ser igual a nem estar dentro de RepoRoot: $BackupRoot / $RepoRoot"
    }
    $templatePath = Join-Path $script:repoRootFull "scripts\hooks\$hookName"
    if (-not (Test-Path -LiteralPath $templatePath -PathType Leaf)) {
        throw "Template do hook ausente: $templatePath"
    }
    $templateText = ConvertTo-LfText (Read-LooseText $templatePath)
    if (-not $templateText.StartsWith('#!/bin/sh')) {
        throw "Template do hook nao comeca com #!/bin/sh: $templatePath"
    }
    $script:templatePath = $templatePath
    $script:templateText = $templateText
    $probe = Invoke-Git -Arguments @('rev-parse', '--git-path', 'hooks')
    if ($probe.ExitCode -ne 0 -or -not $probe.Output) {
        throw "Nao foi possivel resolver o hooks path do Git em ${RepoRoot}: $($probe.Output)"
    }
    $hooksPath = $probe.Output
    if (-not [IO.Path]::IsPathRooted($hooksPath)) {
        $hooksPath = Join-Path $script:repoRootFull $hooksPath
    }
    $script:hooksDir = Get-NormalizedFullPath -Path $hooksPath
    $script:hookPath = Join-Path $script:hooksDir $hookName
}

function Invoke-InstallGitHooks {
    Assert-Preflight
    Write-Host '== workflows git hooks =='
    Write-Host ("Repo:  {0}" -f $script:repoRootFull)
    Write-Host ("Hooks: {0}" -f $script:hooksDir)
    Write-Host ("Hook:  {0}" -f $hookName)

    if (Test-Path -LiteralPath $script:hookPath -PathType Leaf) {
        $existing = ConvertTo-LfText (Read-LooseText $script:hookPath)
        if ($existing -ceq $script:templateText) {
            Write-Host 'Nada a fazer; post-commit ja instalado e atual.'
            return 0
        }
        $backupPath = Backup-File -Path $script:hookPath
        Add-Change ("post-commit anterior preservado em backup: {0}" -f $backupPath)
    }

    if (-not (Test-Path -LiteralPath $script:hooksDir)) {
        New-Item -ItemType Directory -Force -Path $script:hooksDir | Out-Null
    }
    Save-LfText -Path $script:hookPath -Text $script:templateText
    if ((ConvertTo-LfText (Read-LooseText $script:hookPath)) -cne $script:templateText) {
        throw "Hook nao pode ser verificado apos a escrita: $($script:hookPath)"
    }
    Add-Change ("post-commit instalado: {0}" -f $script:hookPath)

    Write-Host 'Mudancas:'
    foreach ($change in $script:changes) { Write-Host ("  - {0}" -f $change) }
    Add-Note 'o hook roda scripts\sync-delivery.ps1 -SkipAhk em segundo plano; log em .local\sync\ (ignorado pelo .gitignore).'
    Add-Note 'hook do Git nao e sessao interativa: a recarga do Prompt Pad segue manual (ahk\reload-prompt-pad.ps1).'
    Write-Host 'Observacoes:'
    foreach ($note in $script:notes) { Write-Host ("  - {0}" -f $note) }
    Write-Host 'Hook instalado; o commit nunca espera nem falha por causa do sync.'
    return 0
}

if ($MyInvocation.InvocationName -ne '.') {
    exit (Invoke-InstallGitHooks)
}
