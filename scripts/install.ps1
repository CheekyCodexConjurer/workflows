#Requires -Version 5.1
<#
.SYNOPSIS
  Sincroniza o sistema workflows e remove o legado do codex-workflows-kit (Codex e OpenCode).
.DESCRIPTION
  Pequeno e idempotente. Faz backup verificado do que modifica em
  <BackupRoot>\<timestamp-aleatorio>\ e sincroniza as skills workflows, codegraph e
  evidence-first em <SkillsRoot>. Atualiza os AGENTS.md do Codex e do OpenCode (bloco
  gerenciado entre marcadores, preservando o restante, criando o arquivo quando ausente)
  e remove somente legado comprovado do codex-workflows-kit. Toda remocao de bloco ou
  secao e validada antes da escrita: marcadores incompletos/duplicados/ambigueos e
  sintaxe nao suportada deixam o arquivo intacto e sao reportados. CodeGraph, provedores
  de modelo, subagentes nativos e integracoes pessoais sao preservados; nunca executa
  push, init, index ou upgrade de MCP e nunca toca auth, dados ou configuracao pessoal
  nao relacionada. As raizes sao parametrizaveis para execucao isolada em diretorios
  temporarios sem tocar o HOME real.
#>
[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string]$BackupRoot,
    [string]$SkillsRoot,
    [string]$CodexRoot,
    [string]$OpenCodeRoot
)

$ErrorActionPreference = 'Stop'

$script:homeUsed = $false
if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
if (-not $BackupRoot) { $BackupRoot = Join-Path $HOME '.workflows-backups'; $script:homeUsed = $true }
if (-not $SkillsRoot) { $SkillsRoot = Join-Path $HOME '.agents\skills'; $script:homeUsed = $true }
if (-not $CodexRoot) {
    if ($env:CODEX_HOME) { $CodexRoot = $env:CODEX_HOME }
    else { $CodexRoot = Join-Path $HOME '.codex'; $script:homeUsed = $true }
}
if (-not $OpenCodeRoot) { $OpenCodeRoot = Join-Path $HOME '.config\opencode'; $script:homeUsed = $true }

$newSkills      = @('workflows', 'codegraph', 'evidence-first')
$legacySkills   = @('mcp-foundation', 'context7-mcp', 'codebase-memory-mcp')
$legacyToml     = @(
    'mcp_servers.deepseek-subagent',
    'mcp_servers.subagents',
    'mcp_servers.serena',
    'mcp_servers.context7',
    'mcp_servers.codebase-memory-mcp',
    'marketplaces.codex-workflows-local'
)
$legacyMcpKeys  = @('deepseek-subagent', 'subagents', 'context7', 'serena', 'codebase-memory-mcp')
$workflowsBegin = '<!-- WORKFLOWS_START -->'
$workflowsEnd   = '<!-- WORKFLOWS_END -->'
$kitMarkerPattern = '^[ \t]*#[ \t]*(?<kind>BEGIN|END)[ \t]+CODEX-WORKFLOWS-KIT(?:[ \t]*:[ \t]*(?<label>[^\r\n#]*?))?[ \t]*(?:#.*)?$'

$script:changes      = [System.Collections.Generic.List[string]]::new()
$script:notes        = [System.Collections.Generic.List[string]]::new()
$script:problems     = [System.Collections.Generic.List[string]]::new()
$script:managedPaths = @()
$script:backupDir    = $null
$script:usedBackup   = $false

$libDir = Join-Path $PSScriptRoot 'lib'
foreach ($libName in @('Toml.ps1', 'Jsonc.ps1')) {
    $libPath = Join-Path $libDir $libName
    if (-not (Test-Path -LiteralPath $libPath -PathType Leaf)) {
        throw "Biblioteca obrigatoria ausente: $libPath"
    }
    . $libPath
}

function Add-Change {
    param([string]$Message)
    $script:changes.Add($Message)
}

function Add-Note {
    param([string]$Message)
    $script:notes.Add($Message)
}

function Add-Problem {
    param([string]$Message)
    $script:problems.Add($Message)
}

function Get-NewLine {
    param([string]$Text)
    if ($Text -match "`r`n") { return "`r`n" }
    return "`n"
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
    $roots = [System.Collections.Generic.List[object]]::new()
    if ($SkillsRoot) { $roots.Add([pscustomobject]@{ Label = 'skills'; Path = [IO.Path]::GetFullPath($SkillsRoot).TrimEnd('\') }) }
    if ($CodexRoot) { $roots.Add([pscustomobject]@{ Label = 'codex'; Path = [IO.Path]::GetFullPath($CodexRoot).TrimEnd('\') }) }
    if ($OpenCodeRoot) { $roots.Add([pscustomobject]@{ Label = 'opencode'; Path = [IO.Path]::GetFullPath($OpenCodeRoot).TrimEnd('\') }) }
    if ($script:homeUsed) { $roots.Add([pscustomobject]@{ Label = 'home'; Path = [IO.Path]::GetFullPath($HOME).TrimEnd('\') }) }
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
        $script:backupDir = Join-Path $BackupRoot ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + $suffix)
    }
    $full = [IO.Path]::GetFullPath($Path)
    $relative = Get-BackupRelativePath -FullPath $full
    $target = Join-Path $script:backupDir $relative
    $backupFull = [IO.Path]::GetFullPath($script:backupDir).TrimEnd('\') + '\'
    if (-not [IO.Path]::GetFullPath($target).StartsWith($backupFull, [StringComparison]::OrdinalIgnoreCase)) {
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

function Get-LineSpans {
    param([string]$Text)
    $lines = [System.Collections.Generic.List[object]]::new()
    $n = $Text.Length
    $i = 0
    $start = 0
    while ($i -lt $n) {
        $c = $Text[$i]
        if ($c -eq "`n" -or $c -eq "`r") {
            $end = $i + 1
            if ($c -eq "`r" -and $end -lt $n -and $Text[$end] -eq "`n") { $end++ }
            $lines.Add([pscustomobject]@{ Start = $start; End = $end; Content = $Text.Substring($start, $end - $start) })
            $i = $end
            $start = $end
        } else {
            $i++
        }
    }
    if ($start -lt $n) {
        $lines.Add([pscustomobject]@{ Start = $start; End = $n; Content = $Text.Substring($start) })
    }
    return @($lines)
}

function Get-KitMarkerMap {
    param([string]$Text, [bool[]]$LineIsCode = $null)
    $markers = [System.Collections.Generic.List[object]]::new()
    if ($Text.IndexOf('CODEX-WORKFLOWS-KIT', [StringComparison]::Ordinal) -ge 0) {
        $lines = Get-LineSpans -Text $Text
        for ($idx = 0; $idx -lt $lines.Count; $idx++) {
            if ($null -ne $LineIsCode -and ($idx -ge $LineIsCode.Count -or -not $LineIsCode[$idx])) { continue }
            $line = $lines[$idx].Content.TrimEnd([char]13, [char]10)
            $m = [regex]::Match($line, $kitMarkerPattern)
            if ($m.Success) {
                $label = ''
                if ($m.Groups['label'].Success) { $label = $m.Groups['label'].Value.Trim() }
                $markers.Add([pscustomobject]@{
                    LineIndex = $idx
                    Kind      = $m.Groups['kind'].Value
                    Label     = $label
                    Start     = $lines[$idx].Start
                    End       = $lines[$idx].End
                })
            }
        }
    }
    $pairs = [System.Collections.Generic.List[object]]::new()
    $open = $null
    foreach ($marker in $markers) {
        if ($marker.Kind -eq 'BEGIN') {
            if ($null -ne $open) {
                throw "Marcadores do kit aninhados ou duplicados (linha $($marker.LineIndex + 1))"
            }
            $open = $marker
        } else {
            if ($null -eq $open) {
                throw "Marcador END sem BEGIN correspondente (linha $($marker.LineIndex + 1))"
            }
            if ($open.Label -cne $marker.Label) {
                throw "Marcadores BEGIN/END com rotulos diferentes (linha $($marker.LineIndex + 1))"
            }
            $pairs.Add([pscustomobject]@{ Begin = $open; End = $marker })
            $open = $null
        }
    }
    if ($null -ne $open) {
        throw "Marcador BEGIN sem END correspondente (linha $($open.LineIndex + 1))"
    }
    return [pscustomobject]@{ Markers = @($markers); Pairs = @($pairs) }
}

function Remove-KitMarkerBlocks {
    param([string]$Text)
    $map = Get-KitMarkerMap -Text $Text
    if ($map.Pairs.Count -eq 0) { return $Text }
    $result = $Text
    for ($i = $map.Pairs.Count - 1; $i -ge 0; $i--) {
        $begin = $map.Pairs[$i].Begin
        $end = $map.Pairs[$i].End
        $result = $result.Substring(0, $begin.Start) + $result.Substring($end.End)
    }
    return $result
}

function Remove-KitMarkerLines {
    param([string]$Text, [bool[]]$LineIsCode = $null)
    $map = Get-KitMarkerMap -Text $Text -LineIsCode $LineIsCode
    if ($map.Markers.Count -eq 0) { return $Text }
    $result = $Text
    for ($i = $map.Markers.Count - 1; $i -ge 0; $i--) {
        $marker = $map.Markers[$i]
        $result = $result.Substring(0, $marker.Start) + $result.Substring($marker.End)
    }
    return $result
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
    throw "Bloco workflows incompleto, duplicado ou ambigueo (BEGIN=$beginCount, END=$endCount)"
}

function Update-AgentsFile {
    param([string]$Path, [string]$Block)
    $directory = Split-Path -Parent $Path
    if ($directory -and -not (Test-Path -LiteralPath $directory)) {
        New-Item -ItemType Directory -Force -Path $directory | Out-Null
    }
    $blockText = $Block.TrimEnd() -replace "`r`n", "`n"
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        $nl = [Environment]::NewLine
        if ($nl -eq "`r`n") { $blockText = $blockText -replace "`n", "`r`n" }
        $content = $workflowsBegin + $nl + $blockText + $nl + $workflowsEnd + $nl
        Save-Text $Path $content
        Add-Change "AGENTS criado: $Path"
        return
    }
    try {
        $original = Read-Text $Path
    } catch {
        Add-Problem "AGENTS.md ilegivel ($Path): $($_.Exception.Message). Arquivo preservado."
        return
    }
    $nl = Get-NewLine $original
    try {
        $text = Remove-KitMarkerBlocks -Text $original
    } catch {
        Add-Problem "AGENTS.md com marcadores de kit invalidos ($Path): $($_.Exception.Message). Arquivo preservado."
        return
    }
    try {
        $span = Get-WorkflowsSpan -Text $text
    } catch {
        Add-Problem "AGENTS.md com bloco workflows invalido ($Path): $($_.Exception.Message). Arquivo preservado."
        return
    }
    if ($nl -eq "`r`n") { $blockText = $blockText -replace "`n", "`r`n" }
    $managed = $workflowsBegin + $nl + $blockText + $nl + $workflowsEnd
    if ($span.Mode -eq 'Replace') {
        $text = $text.Substring(0, $span.BeginIndex) + $managed + $text.Substring($span.EndIndex)
    } else {
        $text = $text.TrimEnd() + $nl + $nl + $managed
    }
    $new = $text.TrimEnd() + $nl
    if ($new -ne $original) {
        Backup-Path $Path
        Save-Text $Path $new
        Add-Change "AGENTS atualizado: $Path"
    }
}

function Get-OpenCodeConfigPaths {
    $candidates = [System.Collections.Generic.List[string]]::new()
    if ($env:OPENCODE_CONFIG) { $candidates.Add($env:OPENCODE_CONFIG) }
    $candidates.Add((Join-Path $OpenCodeRoot 'opencode.jsonc'))
    $candidates.Add((Join-Path $OpenCodeRoot 'opencode.json'))
    $existing = [System.Collections.Generic.List[string]]::new()
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            $full = [IO.Path]::GetFullPath($candidate)
            $seen = $false
            foreach ($known in $existing) { if ($known.Equals($full, [StringComparison]::OrdinalIgnoreCase)) { $seen = $true; break } }
            if (-not $seen) { $existing.Add($full) }
        }
    }
    return @($existing)
}

function Update-OpenCodeConfig {
    $paths = @(Get-OpenCodeConfigPaths)
    if ($paths.Count -eq 0) { return }
    foreach ($path in $paths) {
        try {
            $original = Read-Text $path
        } catch {
            Add-Problem "Config do OpenCode ilegivel ($path): $($_.Exception.Message). Arquivo preservado."
            continue
        }
        try {
            $edit = Remove-JsoncMcpEntries -Text $original -Keys $legacyMcpKeys
        } catch {
            Add-Problem "Config do OpenCode nao suportada ($path): $($_.Exception.Message). Arquivo preservado."
            continue
        }
        if ($edit.Removed.Count -gt 0) {
            Backup-Path $path
            Save-Text $path $edit.Text
            Add-Change ("MCP legado removido do OpenCode ({0}): {1}" -f ($edit.Removed -join ', '), $path)
        }
    }
}

function Update-CodexConfig {
    $path = Join-Path $CodexRoot 'config.toml'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return }
    try {
        $original = Read-Text $path
    } catch {
        Add-Problem "Config do Codex ilegivel ($path): $($_.Exception.Message). Arquivo preservado."
        return
    }
    $text = $original
    try {
        $scan = Get-TomlScan -Text $text
        $text = Remove-KitMarkerLines -Text $text -LineIsCode $scan.LineIsCode
        $text = Remove-TomlSections -Text $text -Names $legacyToml
    } catch {
        Add-Problem "Config do Codex nao suportada ($path): $($_.Exception.Message). Arquivo preservado."
        return
    }
    if ($text -ne $original) {
        Backup-Path $path
        Save-Text $path $text
        Add-Change "config.toml limpo: $path"
    }
}

function Sync-Skills {
    foreach ($name in $newSkills) {
        $source = Join-Path $RepoRoot ".agents\skills\$name"
        $target = Join-Path $SkillsRoot $name
        if (-not (Test-Path -LiteralPath (Join-Path $source 'SKILL.md') -PathType Leaf)) {
            throw "Skill ausente no repositorio: $source"
        }
        if (Test-TreeEqual -Source $source -Target $target) { continue }
        Backup-Path $target
        if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
        if (-not (Test-Path -LiteralPath $SkillsRoot)) { New-Item -ItemType Directory -Force -Path $SkillsRoot | Out-Null }
        Copy-Item -LiteralPath $source -Destination $target -Recurse -Force
        Add-Change "Skill sincronizada: $name"
    }
}

function Get-LegacyManagedPaths {
    $stateDir = Join-Path $CodexRoot 'codex-workflows-kit'
    if (-not (Test-Path -LiteralPath $stateDir -PathType Container)) { return @() }
    $paths = [System.Collections.Generic.List[string]]::new()
    foreach ($file in @(Get-ChildItem -LiteralPath $stateDir -Recurse -File -Filter '*.json' -ErrorAction SilentlyContinue)) {
        try {
            $state = Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($state.PSObject.Properties.Name -contains 'files' -and $state.files) {
                foreach ($record in $state.files) {
                    if ($record.PSObject.Properties.Name -contains 'path' -and $record.path) {
                        $paths.Add([IO.Path]::GetFullPath([string]$record.path))
                    }
                }
            }
        } catch {
            Add-Problem "Estado legado ilegivel (nao removido nesta etapa): $($file.FullName)"
        }
    }
    return @($paths)
}

function Test-SkillFolderProvenance {
    param([string]$Path)
    $full = [IO.Path]::GetFullPath($Path)
    foreach ($managed in $script:managedPaths) {
        if ($managed.Equals($full, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    $files = @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue)
    if ($files.Count -eq 0) { return $false }
    foreach ($file in $files) {
        $fileFull = [IO.Path]::GetFullPath($file.FullName)
        $proven = $false
        foreach ($managed in $script:managedPaths) {
            if ($managed.Equals($fileFull, [StringComparison]::OrdinalIgnoreCase)) { $proven = $true; break }
        }
        if ($proven) { continue }
        try {
            $content = Read-Text $file.FullName
        } catch {
            return $false
        }
        if ($content.IndexOf('CODEX-WORKFLOWS-KIT', [StringComparison]::Ordinal) -ge 0) { continue }
        return $false
    }
    return $true
}

function Remove-LegacySkills {
    foreach ($name in $legacySkills) {
        $path = Join-Path $SkillsRoot $name
        if (-not (Test-Path -LiteralPath $path)) { continue }
        if (-not (Test-SkillFolderProvenance -Path $path)) {
            Add-Note "Skill legada preservada (sem procedencia comprovada): $path"
            continue
        }
        Backup-Path $path
        Remove-Item -LiteralPath $path -Recurse -Force
        Add-Change "Skill legada removida: $path"
    }
}

function Remove-LegacyCodexState {
    $stateDir = Join-Path $CodexRoot 'codex-workflows-kit'
    if (Test-Path -LiteralPath $stateDir) {
        Backup-Path $stateDir
        Remove-Item -LiteralPath $stateDir -Recurse -Force
        Add-Change "Estado legado removido: $stateDir"
    }
    $cacheDir = Join-Path $CodexRoot 'plugins\cache\codex-workflows-local'
    if (Test-Path -LiteralPath $cacheDir) {
        $sizeMb = [math]::Round(((Get-ChildItem -LiteralPath $cacheDir -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 1)
        if ($sizeMb -le 100) {
            Backup-Path $cacheDir
            Remove-Item -LiteralPath $cacheDir -Recurse -Force
            Add-Change "Cache legado removido: $cacheDir ($sizeMb MB)"
        } else {
            Add-Note "Cache legado grande ($sizeMb MB), preservado: $cacheDir"
        }
    }
}

function Write-Validation {
    foreach ($name in $newSkills) {
        if (-not (Test-Path -LiteralPath (Join-Path $SkillsRoot "$name\SKILL.md") -PathType Leaf)) {
            Add-Problem "Skill ausente: $name"
        }
    }
    foreach ($agentsPath in @((Join-Path $CodexRoot 'AGENTS.md'), (Join-Path $OpenCodeRoot 'AGENTS.md'))) {
        if (-not (Test-Path -LiteralPath $agentsPath -PathType Leaf)) {
            Add-Problem "AGENTS.md ausente: $agentsPath"
            continue
        }
        try {
            $text = Read-Text $agentsPath
        } catch {
            Add-Problem "AGENTS.md ilegivel: $agentsPath ($($_.Exception.Message))"
            continue
        }
        if ($text.IndexOf('CODEX-WORKFLOWS-KIT', [StringComparison]::Ordinal) -ge 0) {
            Add-Problem "Marcador do kit presente: $agentsPath"
        }
        $beginCount = ([regex]::Matches($text, [regex]::Escape($workflowsBegin))).Count
        $endCount = ([regex]::Matches($text, [regex]::Escape($workflowsEnd))).Count
        if ($beginCount -ne 1 -or $endCount -ne 1) {
            Add-Problem "Bloco workflows ausente ou invalido: $agentsPath"
        }
    }
    $tomlPath = Join-Path $CodexRoot 'config.toml'
    if (Test-Path -LiteralPath $tomlPath -PathType Leaf) {
        $toml = $null
        try {
            $toml = Read-Text $tomlPath
        } catch {
            Add-Problem "config.toml ilegivel: $($_.Exception.Message)"
        }
        if ($null -ne $toml) {
            $scan = $null
            try {
                $scan = Get-TomlScan -Text $toml
            } catch {
                Add-Problem "config.toml ilegivel/nao suportado: $($_.Exception.Message)"
            }
            if ($null -ne $scan) {
                try {
                    $markerMap = Get-KitMarkerMap -Text $toml -LineIsCode $scan.LineIsCode
                    if ($markerMap.Markers.Count -gt 0) {
                        Add-Problem "Marcador do kit presente no config.toml"
                    }
                } catch {
                    Add-Problem "Marcadores do kit invalidos no config.toml: $($_.Exception.Message)"
                }
                $headers = @($scan.Headers)
                foreach ($name in $legacyToml) {
                    $target = @($name.Split('.'))
                    foreach ($header in $headers) {
                        if (Test-TomlNameMatch -Segments $header.Segments -Target $target) {
                            Add-Problem "Secao legada no config.toml: $name"
                            break
                        }
                    }
                }
                $hasCodegraph = $false
                foreach ($header in $headers) {
                    if ($header.Segments.Count -eq 2 -and $header.Segments[0] -ceq 'mcp_servers' -and $header.Segments[1] -ceq 'codegraph') {
                        $hasCodegraph = $true
                        break
                    }
                }
                if (-not $hasCodegraph) { Add-Note 'CodeGraph nao configurado no Codex (auto-preparacao autorizada).' }
            }
        }
    }
    if ($env:OPENCODE_CONFIG -and -not (Test-Path -LiteralPath $env:OPENCODE_CONFIG -PathType Leaf)) {
        Add-Note "OPENCODE_CONFIG definido mas arquivo inexistente: $env:OPENCODE_CONFIG"
    }
    $codegraphSeen = $false
    $configCount = 0
    foreach ($path in @(Get-OpenCodeConfigPaths)) {
        $configCount++
        try {
            $edit = Remove-JsoncMcpEntries -Text (Read-Text $path) -Keys $legacyMcpKeys
            if ($edit.Removed.Count -gt 0) {
                Add-Problem "MCP legado ainda presente no OpenCode: $path ($($edit.Removed -join ', '))"
            }
            if ($edit.RemainingKeys -ccontains 'codegraph') { $codegraphSeen = $true }
        } catch {
            Add-Problem "Config do OpenCode ilegivel/nao suportada ($path): $($_.Exception.Message)"
        }
    }
    if ($configCount -eq 0) { Add-Note "Nenhuma config do OpenCode encontrada em $OpenCodeRoot." }
    if (-not $codegraphSeen) { Add-Note 'CodeGraph nao configurado no OpenCode (auto-preparacao autorizada).' }
}

function Assert-Preflight {
    if (-not (Test-Path -LiteralPath $RepoRoot -PathType Container)) {
        throw "RepoRoot inexistente: $RepoRoot"
    }
    foreach ($root in @($BackupRoot, $SkillsRoot, $CodexRoot, $OpenCodeRoot)) {
        if (-not [IO.Path]::IsPathRooted($root)) {
            throw "Raiz nao absoluta: $root"
        }
    }
    $sourceAgents = Join-Path $RepoRoot 'AGENTS.md'
    if (-not (Test-Path -LiteralPath $sourceAgents -PathType Leaf)) {
        throw "AGENTS.md ausente no repositorio: $sourceAgents"
    }
    foreach ($name in $newSkills) {
        $skillMd = Join-Path $RepoRoot ".agents\skills\$name\SKILL.md"
        if (-not (Test-Path -LiteralPath $skillMd -PathType Leaf)) {
            throw "Skill ausente no repositorio: $skillMd"
        }
    }
}

function Invoke-WorkflowsInstall {
    Assert-Preflight

    Write-Host "== workflows install =="
    Write-Host ("Repo:     {0}" -f $RepoRoot)
    Write-Host ("Skills:   {0}" -f $SkillsRoot)
    Write-Host ("Codex:    {0}" -f $CodexRoot)
    Write-Host ("OpenCode: {0}" -f $OpenCodeRoot)
    Write-Host ("Backup:   {0}" -f $BackupRoot)

    $script:managedPaths = @(Get-LegacyManagedPaths)

    Remove-LegacySkills
    Sync-Skills
    $agentsBlock = Read-Text (Join-Path $RepoRoot 'AGENTS.md')
    Update-AgentsFile -Path (Join-Path $CodexRoot 'AGENTS.md') -Block $agentsBlock
    Update-AgentsFile -Path (Join-Path $OpenCodeRoot 'AGENTS.md') -Block $agentsBlock
    Update-CodexConfig
    Update-OpenCodeConfig
    Remove-LegacyCodexState

    if ($script:changes.Count -eq 0) {
        Write-Host "Nada a fazer; sistema ja sincronizado."
    } else {
        Write-Host "Mudancas:"
        foreach ($change in $script:changes) { Write-Host ("  - {0}" -f $change) }
    }
    if ($script:usedBackup) { Write-Host ("Backup: {0}" -f $script:backupDir) }

    Write-Validation
    if ($script:notes.Count -gt 0) {
        Write-Host "Observacoes:"
        foreach ($note in $script:notes) { Write-Host ("  - {0}" -f $note) }
    }
    if ($script:problems.Count -gt 0) {
        Write-Host "Validacao com problemas:"
        foreach ($problem in $script:problems) { Write-Host ("  ! {0}" -f $problem) }
        exit 1
    }
    Write-Host "Validacao OK (CodeGraph preservado; sem push; sem init/index/upgrade)."
}

if ($MyInvocation.InvocationName -ne '.') {
    Invoke-WorkflowsInstall
}
