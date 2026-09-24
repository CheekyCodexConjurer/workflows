#Requires -Version 5.1
<#
.SYNOPSIS
  Sincroniza o sistema workflows e remove o legado do codex-workflows-kit.
.DESCRIPTION
  Pequeno e idempotente. Faz backup timestamped do que modifica em
  ~\.workflows-backups\<timestamp>\, sincroniza as skills workflows, codegraph e
  evidence-first em ~\.agents\skills, atualiza os AGENTS.md globais (bloco
  gerenciado entre marcadores, preservando o restante) e remove somente legado
  conhecido do codex-workflows-kit. CodeGraph e os subagentes nativos sao
  preservados; nunca executa push, init, index ou upgrade de MCP, e nunca toca
  auth, dados ou configuracao pessoal nao relacionada.
#>
[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string]$BackupRoot
)

$ErrorActionPreference = 'Stop'

if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
if (-not $BackupRoot) { $BackupRoot = Join-Path $HOME '.workflows-backups' }

$newSkills      = @('workflows', 'codegraph', 'evidence-first')
$legacyShared   = @('mcp-foundation', 'context7-mcp', 'codebase-memory-mcp')
$legacyGemini   = @('workflows', 'evidence-first', 'mcp-foundation', 'context7-mcp', 'codebase-memory-mcp')
$legacyToml     = @(
    'mcp_servers.deepseek-subagent',
    'mcp_servers.serena',
    'mcp_servers.context7',
    'mcp_servers.codebase-memory-mcp',
    'marketplaces.codex-workflows-local'
)
$legacyMcpKeys  = @('context7', 'serena', 'codebase-memory-mcp')
$workflowsBegin = '<!-- WORKFLOWS_START -->'
$workflowsEnd   = '<!-- WORKFLOWS_END -->'
$kitBegin       = '^\s*#\s*BEGIN\s+CODEX-WORKFLOWS-KIT\s*$'
$kitEnd         = '^\s*#\s*END\s+CODEX-WORKFLOWS-KIT\s*$'

$timestamp    = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupDir    = Join-Path $BackupRoot $timestamp
$skillsRoot   = Join-Path $HOME '.agents\skills'
$codexRoot    = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
$opencodeRoot = Join-Path $HOME '.config\opencode'
$geminiRoot   = Join-Path $HOME '.gemini'

$script:changes    = New-Object System.Collections.Generic.List[string]
$script:notes      = New-Object System.Collections.Generic.List[string]
$script:usedBackup = $false

function Get-NewLine {
    param([string]$Text)
    if ($Text -match "`r`n") { return "`r`n" }
    return "`n"
}

function Read-Text {
    param([string]$Path)
    return [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($Path))
}

function Backup-Path {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $relative = $Path
    if ($Path.StartsWith($HOME, [StringComparison]::OrdinalIgnoreCase)) {
        $relative = $Path.Substring($HOME.Length).TrimStart('\')
    }
    $target = Join-Path $backupDir $relative
    $parent = Split-Path -Parent $target
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Force -Path $parent | Out-Null
    }
    if (Test-Path -LiteralPath $Path -PathType Container) {
        Copy-Item -LiteralPath $Path -Destination $target -Recurse -Force
    } else {
        Copy-Item -LiteralPath $Path -Destination $target -Force
    }
    $script:usedBackup = $true
}

function Save-Text {
    param([string]$Path, [string]$Text)
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

function Remove-TomlSections {
    param([string]$Text, [string[]]$Names)
    $nl = Get-NewLine $Text
    $kept = New-Object System.Collections.Generic.List[string]
    $skipping = $false
    foreach ($line in ($Text -split "`r?`n")) {
        $trimmed = $line.Trim()
        if ($trimmed.StartsWith('[') -and $trimmed.Contains(']')) {
            $header = $trimmed.TrimStart('[')
            $header = $header.Substring(0, $header.IndexOf(']'))
            $skipping = $false
            foreach ($name in $Names) {
                if ($header -eq $name -or $header.StartsWith($name + '.')) { $skipping = $true; break }
            }
        }
        if (-not $skipping) { $kept.Add($line) }
    }
    return ($kept -join $nl)
}

function Remove-KitMarkerLines {
    param([string]$Text)
    $nl = Get-NewLine $Text
    $kept = New-Object System.Collections.Generic.List[string]
    foreach ($line in ($Text -split "`r?`n")) {
        if ($line.Trim() -notmatch '^#\s*(BEGIN|END)\s+CODEX-WORKFLOWS-KIT') { $kept.Add($line) }
    }
    return ($kept -join $nl)
}

function Remove-MarkedBlock {
    param([string]$Text, [string]$BeginPattern, [string]$EndPattern)
    $nl = Get-NewLine $Text
    $kept = New-Object System.Collections.Generic.List[string]
    $inside = $false
    foreach ($line in ($Text -split "`r?`n")) {
        if (-not $inside -and $line -match $BeginPattern) { $inside = $true; continue }
        if ($inside) {
            if ($line -match $EndPattern) { $inside = $false }
            continue
        }
        $kept.Add($line)
    }
    return ($kept -join $nl)
}

function Test-TreeEqual {
    param([string]$Source, [string]$Target)
    if (-not (Test-Path -LiteralPath $Target)) { return $false }
    $sourceFiles = @(Get-ChildItem -LiteralPath $Source -Recurse -File)
    $targetFiles = @(Get-ChildItem -LiteralPath $Target -Recurse -File)
    if ($sourceFiles.Count -ne $targetFiles.Count) { return $false }
    foreach ($file in $sourceFiles) {
        $relative = $file.FullName.Substring($Source.Length)
        $other = Join-Path $Target $relative
        if (-not (Test-Path -LiteralPath $other -PathType Leaf)) { return $false }
        if ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $other -Algorithm SHA256).Hash) { return $false }
    }
    return $true
}

function Sync-Skills {
    foreach ($name in $newSkills) {
        $source = Join-Path $RepoRoot ".agents\skills\$name"
        $target = Join-Path $skillsRoot $name
        if (-not (Test-Path -LiteralPath (Join-Path $source 'SKILL.md') -PathType Leaf)) {
            throw "Skill ausente no repositorio: $source"
        }
        if (Test-TreeEqual $source $target) { continue }
        Backup-Path $target
        if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
        if (-not (Test-Path -LiteralPath $skillsRoot)) { New-Item -ItemType Directory -Force -Path $skillsRoot | Out-Null }
        Copy-Item -LiteralPath $source -Destination $target -Recurse -Force
        $script:changes.Add("Skill sincronizada: $name")
    }
}

function Remove-LegacySkills {
    $roots = @($skillsRoot, (Join-Path $geminiRoot 'antigravity\skills'), (Join-Path $geminiRoot 'config\skills'))
    foreach ($root in $roots) {
        if (-not (Test-Path -LiteralPath $root)) { continue }
        $names = if ($root -eq $skillsRoot) { $legacyShared } else { $legacyGemini }
        foreach ($name in $names) {
            $path = Join-Path $root $name
            if (Test-Path -LiteralPath $path) {
                Backup-Path $path
                Remove-Item -LiteralPath $path -Recurse -Force
                $script:changes.Add("Legado removido: $path")
            }
        }
    }
}

function Update-AgentsFile {
    param([string]$Path, [string]$Block)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $original = Read-Text $Path
    $nl = Get-NewLine $original
    $text = Remove-MarkedBlock $original $kitBegin $kitEnd
    $text = $text.TrimEnd()
    $blockText = $Block.TrimEnd() -replace "`r`n", "`n"
    if ($nl -eq "`r`n") { $blockText = $blockText -replace "`n", "`r`n" }
    $managed = $workflowsBegin + $nl + $blockText + $nl + $workflowsEnd
    $beginIdx = $text.IndexOf($workflowsBegin)
    $endIdx = $text.IndexOf($workflowsEnd)
    if ($beginIdx -ge 0 -and $endIdx -gt $beginIdx) {
        $text = $text.Substring(0, $beginIdx) + $managed + $text.Substring($endIdx + $workflowsEnd.Length)
    } else {
        $text = $text + $nl + $nl + $managed
    }
    $new = $text.TrimEnd() + $nl
    if ($new -ne $original) {
        Backup-Path $Path
        Save-Text $Path $new
        $script:changes.Add("AGENTS atualizado: $Path")
    }
}

function Update-CodexConfig {
    $path = Join-Path $codexRoot 'config.toml'
    if (-not (Test-Path -LiteralPath $path)) { return }
    $original = Read-Text $path
    $nl = Get-NewLine $original
    $text = Remove-TomlSections $original $legacyToml
    $text = Remove-KitMarkerLines $text
    $text = $text -replace '(?:\r?\n){3,}', ($nl + $nl)
    $new = $text.TrimEnd() + $nl
    if ($new -ne $original) {
        Backup-Path $path
        Save-Text $path $new
        $script:changes.Add("config.toml limpo: $path")
    }
}

function Update-OpenCodeConfig {
    $path = Join-Path $opencodeRoot 'opencode.jsonc'
    if (-not (Test-Path -LiteralPath $path)) { return }
    $original = Read-Text $path
    $nl = Get-NewLine $original
    try {
        $config = $original | ConvertFrom-Json
    } catch {
        Write-Warning "Config do OpenCode nao e JSON puro; nao alterei: $path"
        return
    }
    $changed = $false
    if ($config.PSObject.Properties.Name -contains 'mcp' -and $config.mcp) {
        foreach ($key in $legacyMcpKeys) {
            if ($config.mcp.PSObject.Properties.Name -contains $key) {
                $config.mcp.PSObject.Properties.Remove($key)
                $changed = $true
            }
        }
        if ($config.mcp.PSObject.Properties.Name -contains 'codegraph') {
            $command = @($config.mcp.codegraph.command) -join ' '
            if ($command -ne 'codegraph serve --mcp') {
                $config.mcp.codegraph.command = @('codegraph', 'serve', '--mcp')
                $changed = $true
            }
        }
    }
    if ($changed) {
        Backup-Path $path
        Save-Text $path (($config | ConvertTo-Json -Depth 100) + $nl)
        $script:changes.Add("opencode.jsonc limpo: $path")
    }
}

function Update-GeminiAgents {
    $path = Join-Path $geminiRoot 'config\GEMINI.md'
    if (-not (Test-Path -LiteralPath $path)) { return }
    $original = Read-Text $path
    $nl = Get-NewLine $original
    $text = (Remove-MarkedBlock $original $kitBegin $kitEnd).Trim()
    $new = $text + $nl
    if ($new -ne $original) {
        Backup-Path $path
        Save-Text $path $new
        $script:changes.Add("GEMINI.md limpo: $path")
    }
}

function Remove-LegacyCodexState {
    $stateDir = Join-Path $codexRoot 'codex-workflows-kit'
    if (Test-Path -LiteralPath $stateDir) {
        Backup-Path $stateDir
        Remove-Item -LiteralPath $stateDir -Recurse -Force
        $script:changes.Add("Estado legado removido: $stateDir")
    }
    $cacheDir = Join-Path $codexRoot 'plugins\cache\codex-workflows-local'
    if (Test-Path -LiteralPath $cacheDir) {
        $sizeMb = [math]::Round(((Get-ChildItem -LiteralPath $cacheDir -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 1)
        if ($sizeMb -le 100) {
            Backup-Path $cacheDir
            Remove-Item -LiteralPath $cacheDir -Recurse -Force
            $script:changes.Add("Cache legado removido: $cacheDir ($sizeMb MB)")
        } else {
            Write-Warning "Cache legado grande ($sizeMb MB), preservado: $cacheDir"
        }
    }
}

function Write-Validation {
    $problems = New-Object System.Collections.Generic.List[string]
    foreach ($name in $newSkills) {
        if (-not (Test-Path -LiteralPath (Join-Path $skillsRoot "$name\SKILL.md") -PathType Leaf)) {
            $problems.Add("Skill ausente: $name")
        }
    }
    foreach ($name in $legacyShared) {
        if (Test-Path -LiteralPath (Join-Path $skillsRoot $name)) { $problems.Add("Skill legada presente: $name") }
    }
    $tomlPath = Join-Path $codexRoot 'config.toml'
    if (Test-Path -LiteralPath $tomlPath) {
        $toml = Read-Text $tomlPath
        foreach ($name in $legacyToml) {
            if ($toml -match ('(?m)^\s*\[' + [regex]::Escape($name) + '(\]|\.)')) {
                $problems.Add("Secao legada no config.toml: $name")
            }
        }
        if ($toml -notmatch [regex]::Escape('[mcp_servers.codegraph]')) { $script:notes.Add('CodeGraph nao configurado no Codex (auto-preparacao autorizada).') }
        if ($toml -match 'CODEX-WORKFLOWS-KIT') { $problems.Add('Marcador do kit presente no config.toml') }
    }
    foreach ($agentsPath in @((Join-Path $codexRoot 'AGENTS.md'), (Join-Path $opencodeRoot 'AGENTS.md'))) {
        if (Test-Path -LiteralPath $agentsPath) {
            $text = Read-Text $agentsPath
            if ($text -match 'CODEX-WORKFLOWS-KIT') { $problems.Add("Marcador do kit presente: $agentsPath") }
            if ($text -notmatch [regex]::Escape($workflowsBegin)) { $problems.Add("Bloco workflows ausente: $agentsPath") }
        }
    }
    $ocPath = Join-Path $opencodeRoot 'opencode.jsonc'
    if (Test-Path -LiteralPath $ocPath) {
        try {
            $config = (Read-Text $ocPath) | ConvertFrom-Json
            foreach ($key in $legacyMcpKeys) {
                if ($config.mcp.PSObject.Properties.Name -contains $key) { $problems.Add("MCP legado no OpenCode: $key") }
            }
            if ($config.mcp.PSObject.Properties.Name -notcontains 'codegraph') { $script:notes.Add('CodeGraph nao configurado no OpenCode (auto-preparacao autorizada).') }
        } catch {
            $problems.Add("Config do OpenCode nao e JSON puro: $ocPath")
        }
    }
    return $problems
}

Write-Host "== workflows install =="
Write-Host ("Repo:    {0}" -f $RepoRoot)
Write-Host ("Codex:   {0}" -f $codexRoot)
Write-Host ("OpenCode:{0}" -f $opencodeRoot)

Remove-LegacySkills
Sync-Skills
$agentsBlock = Read-Text (Join-Path $RepoRoot 'AGENTS.md')
Update-AgentsFile -Path (Join-Path $codexRoot 'AGENTS.md') -Block $agentsBlock
Update-AgentsFile -Path (Join-Path $opencodeRoot 'AGENTS.md') -Block $agentsBlock
Update-CodexConfig
Update-OpenCodeConfig
Update-GeminiAgents
Remove-LegacyCodexState

if ($script:changes.Count -eq 0) {
    Write-Host "Nada a fazer; sistema ja sincronizado."
} else {
    Write-Host "Mudancas:"
    foreach ($change in $script:changes) { Write-Host ("  - {0}" -f $change) }
}
if ($script:usedBackup) { Write-Host ("Backup: {0}" -f $backupDir) }

$problems = Write-Validation
if ($script:notes.Count -gt 0) {
    Write-Host "Observacoes:"
    foreach ($note in $script:notes) { Write-Host ("  - {0}" -f $note) }
}
if ($problems.Count -gt 0) {
    Write-Host "Validacao com problemas:"
    foreach ($problem in $problems) { Write-Host ("  ! {0}" -f $problem) }
    exit 1
}
Write-Host "Validacao OK (CodeGraph preservado; sem push; sem init/index/upgrade)."
