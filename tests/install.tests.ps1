#Requires -Version 5.1
# Suite for scripts/install.ps1. Every run uses fresh temp roots; the real HOME is never a destination.

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Common.ps1')

$repoRoot    = Split-Path -Parent $PSScriptRoot
$installer   = Join-Path $repoRoot 'scripts\install.ps1'
$fixtureRoot = Join-Path $PSScriptRoot 'fixtures\install'
$fixtureRepo = Join-Path $fixtureRoot 'repo'
$configRoot  = Join-Path $fixtureRoot 'config'
$legacySkillFixture = Join-Path $fixtureRoot 'legacy-skill\mcp-foundation'

$tempRoots = [System.Collections.Generic.List[string]]::new()

function Read-Utf8 {
    param([Parameter(Mandatory)][string]$Path)
    return [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($Path))
}

function Write-Utf8 {
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$Text)
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-Sha {
    param([Parameter(Mandatory)][string]$Path)
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}

function Get-TreeShaMap {
    param([Parameter(Mandatory)][string]$Path)
    $map = @{}
    foreach ($file in @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue)) {
        $relative = $file.FullName.Substring($Path.Length)
        $map[$relative] = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
    }
    return $map
}

function Test-TreeShaMapEqual {
    param($Before, $After)
    if ($Before.Count -ne $After.Count) { return $false }
    foreach ($key in $Before.Keys) {
        if (-not $After.ContainsKey($key)) { return $false }
        if ($Before[$key] -ne $After[$key]) { return $false }
    }
    return $true
}

function New-TestRoot {
    param([string]$Name = 'install')
    $root = New-TempRoot -Name $Name
    $tempRoots.Add($root)
    return $root
}

function New-TestEnvironment {
    $root = New-TestRoot -Name 'install-env'
    $repo = Join-Path $root 'repo'
    Copy-Item -LiteralPath $fixtureRepo -Destination $repo -Recurse -Force
    $testEnv = @{
        Root     = $root
        Repo     = $repo
        Backup   = Join-Path $root 'backups'
        Skills   = Join-Path $root 'skills'
        Codex    = Join-Path $root 'codex'
        OpenCode = Join-Path $root 'opencode'
    }
    return $testEnv
}

function Invoke-Install {
    param(
        [Parameter(Mandatory)][hashtable]$TestEnv,
        [string]$OpenCodeConfig
    )
    $previous = $env:OPENCODE_CONFIG
    $previousErrorAction = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        if ($PSBoundParameters.ContainsKey('OpenCodeConfig')) { $env:OPENCODE_CONFIG = $OpenCodeConfig }
        else { $env:OPENCODE_CONFIG = '' }
        $arguments = @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $installer,
            '-RepoRoot', $TestEnv.Repo,
            '-BackupRoot', $TestEnv.Backup,
            '-SkillsRoot', $TestEnv.Skills,
            '-CodexRoot', $TestEnv.Codex,
            '-OpenCodeRoot', $TestEnv.OpenCode
        )
        return Get-ChildOutput -Command 'powershell' -Arguments $arguments
    } finally {
        $env:OPENCODE_CONFIG = $previous
        $ErrorActionPreference = $previousErrorAction
    }
}

function New-AgentsFile {
    param([Parameter(Mandatory)][string]$CodexRoot, [Parameter(Mandatory)][string]$Text)
    New-Item -ItemType Directory -Force -Path $CodexRoot | Out-Null
    Write-Utf8 (Join-Path $CodexRoot 'AGENTS.md') $Text
}

$legacyBaselineCommit = 'b2b16e6'
$legacyFunctionNames = @('Get-NewLine', 'Remove-MarkedBlock', 'Remove-TomlSections')
$legacyOnlyFunctionNames = @('Remove-MarkedBlock', 'Update-GeminiAgents')

function Select-LegacyFunctionSource {
    param([string]$SourceText)
    if ([string]::IsNullOrWhiteSpace($SourceText)) { return $null }
    try {
        $tokens = $null
        $parseErrors = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseInput($SourceText, [ref]$tokens, [ref]$parseErrors)
        if ($parseErrors.Count -gt 0) { return $null }
        $found = @{}
        foreach ($fn in $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
            $found[$fn.Name] = $fn
        }
        foreach ($name in $legacyFunctionNames) {
            if (-not $found.ContainsKey($name)) { return $null }
        }
        $parts = @($legacyFunctionNames | ForEach-Object { $found[$_].Extent.Text })
        return ($parts -join "`n`n")
    } catch {
        return $null
    }
}

function Get-LegacyFunctionSource {
    param([string]$Commit = $legacyBaselineCommit)
    try {
        & git -C $repoRoot cat-file -e "${Commit}^{commit}" 2>$null
        if ($LASTEXITCODE -ne 0) { return $null }
        $old = & git -C $repoRoot show "${Commit}:scripts/install.ps1" 2>$null | Out-String
        if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($old)) { return $null }
        return (Select-LegacyFunctionSource -SourceText $old)
    } catch {
        return $null
    }
}

Write-Host '== [RED] comportamento legado (baseline auditado, sem fluxo principal) ==' -ForegroundColor Cyan
$currentInstallerText = Read-Utf8 $installer
$currentLibText = ''
foreach ($libFile in @(Get-ChildItem -LiteralPath (Join-Path $repoRoot 'scripts\lib') -File -Filter '*.ps1' -ErrorAction SilentlyContinue)) {
    $currentLibText += Read-Utf8 $libFile.FullName
}
Assert-True ($null -eq (Select-LegacyFunctionSource -SourceText $currentInstallerText)) 'RED: installador sob teste nao contem as funcoes legadas do baseline'
$syntheticLegacySource = 'function Get-NewLine { param([string]$Text) return "`n" }' + "`n`n" +
    'function Remove-MarkedBlock { param([string]$Text, [string]$BeginPattern, [string]$EndPattern) return $Text }' + "`n`n" +
    'function Remove-TomlSections { param([string]$Text, [string[]]$Names) return $Text }'
Assert-True ($null -ne (Select-LegacyFunctionSource -SourceText $syntheticLegacySource)) 'RED: seletor reconhece fonte que contem as funcoes legadas'
Assert-True ($null -eq (Get-LegacyFunctionSource -Commit '0000000000000000000000000000000000000000')) 'RED: commit ausente retorna null (skip seguro, sem excecao)'
foreach ($legacyName in $legacyOnlyFunctionNames) {
    Assert-True (-not (($currentInstallerText + $currentLibText).Contains("function $legacyName"))) "RED: $legacyName (exclusiva do legado) ausente do codigo sob teste"
}
$legacySource = Get-LegacyFunctionSource
if ($null -eq $legacySource) {
    Write-Host ("  SKIP  baseline legado indisponivel (commit {0} ausente ou funcoes legadas nao encontradas); demonstracao RED nao executada" -f $legacyBaselineCommit)
} else {
    $legacyDir = New-TestRoot -Name 'install-red'
    $legacyFile = Join-Path $legacyDir 'legacy-functions.ps1'
    Write-Utf8 $legacyFile $legacySource
    . $legacyFile
    $legacyBeginPattern = '^\s*#\s*BEGIN\s+CODEX-WORKFLOWS-KIT\s*$'
    $legacyEndPattern = '^\s*#\s*END\s+CODEX-WORKFLOWS-KIT\s*$'

    $redText1 = '# pessoal' + "`n" + '# BEGIN CODEX-WORKFLOWS-KIT' + "`n" + 'segredo do kit' + "`n" + 'linha pessoal apos' + "`n"
    $redResult1 = Remove-MarkedBlock -Text $redText1 -BeginPattern $legacyBeginPattern -EndPattern $legacyEndPattern
    Assert-True (-not $redResult1.Contains('linha pessoal apos')) 'RED: Remove-MarkedBlock antigo perde texto apos BEGIN sem END'

    $redText2 = '# BEGIN CODEX-WORKFLOWS-KIT: runtime' + "`n" + 'conteudo legado runtime' + "`n" + '# END CODEX-WORKFLOWS-KIT: runtime' + "`n"
    $redResult2 = Remove-MarkedBlock -Text $redText2 -BeginPattern $legacyBeginPattern -EndPattern $legacyEndPattern
    Assert-True ($redResult2.Contains('conteudo legado runtime')) 'RED: matcher antigo nao remove bloco legado com sufixo : runtime'

    $redText3 = '[notes]' + "`n" + 'text = """' + "`n" + '[mcp_servers.serena]' + "`n" + '"""' + "`n" + 'keep = "x"' + "`n"
    $redResult3 = Remove-TomlSections -Text $redText3 -Names @('mcp_servers.serena')
    Assert-True (-not $redResult3.Contains('keep = "x"')) 'RED: Remove-TomlSections antigo perde texto dentro de string multilinha'

    $jsoncRejected = $false
    try { $null = ('{"a": 1, // comentario' + "`n" + '}' | ConvertFrom-Json) } catch { $jsoncRejected = $true }
    Assert-True $jsoncRejected 'RED: ConvertFrom-Json rejeita JSONC com comentario'
}

$functionRoot = New-TestRoot -Name 'install-funcs'
. $installer -RepoRoot $functionRoot -BackupRoot (Join-Path $functionRoot 'backups') -SkillsRoot (Join-Path $functionRoot 'skills') -CodexRoot (Join-Path $functionRoot 'codex') -OpenCodeRoot (Join-Path $functionRoot 'opencode')

Write-Host '== Read-Text: decoder UTF-8 estrito ==' -ForegroundColor Cyan
$fffdPath = Join-Path $functionRoot 'valid-fffd.txt'
[IO.File]::WriteAllBytes($fffdPath, [byte[]]@(0xEF, 0xBF, 0xBD))
$fffdText = Read-Text $fffdPath
Assert-TextEquals ([char]0xFFFD).ToString() $fffdText 'Read-Text aceita U+FFFD real (UTF-8 valido)'
$invalidUtf8Path = Join-Path $functionRoot 'invalid-utf8.bin'
[IO.File]::WriteAllBytes($invalidUtf8Path, [byte[]]@(0xFF, 0xFE))
$invalidUtf8Threw = $false
try { $null = Read-Text $invalidUtf8Path } catch { $invalidUtf8Threw = $true }
Assert-True $invalidUtf8Threw 'Read-Text rejeita bytes UTF-8 invalidos'

Write-Host '== instalacao limpa: AGENTS.md ausente no Codex e no OpenCode ==' -ForegroundColor Cyan
$freshEnv = New-TestEnvironment
$freshRun = Invoke-Install -TestEnv $freshEnv
Assert-Equal 0 $freshRun.ExitCode 'instalacao limpa: exit code 0'
Assert-TextContains $freshRun.Output 'Validacao OK' 'instalacao limpa: validacao sem problemas'
Assert-FileExists (Join-Path $freshEnv.Codex 'AGENTS.md') 'Codex AGENTS.md criado'
Assert-FileExists (Join-Path $freshEnv.OpenCode 'AGENTS.md') 'OpenCode AGENTS.md criado'
foreach ($skill in @('workflows', 'codegraph', 'evidence-first')) {
    Assert-FileExists (Join-Path $freshEnv.Skills "$skill\SKILL.md") "skill $skill sincronizada"
}
$freshCodexAgents = Read-Utf8 (Join-Path $freshEnv.Codex 'AGENTS.md')
Assert-TextContains $freshCodexAgents '<!-- WORKFLOWS_START -->' 'Codex AGENTS.md com marcador inicial do bloco gerenciado'
Assert-TextContains $freshCodexAgents '<!-- WORKFLOWS_END -->' 'Codex AGENTS.md com marcador final do bloco gerenciado'
Assert-TextContains $freshCodexAgents '# Fixture Repo Rules' 'Codex AGENTS.md com o conteudo do repo'
$freshOpenCodeAgents = Read-Utf8 (Join-Path $freshEnv.OpenCode 'AGENTS.md')
Assert-TextContains $freshOpenCodeAgents '<!-- WORKFLOWS_START -->' 'OpenCode AGENTS.md com bloco gerenciado'

Write-Host '== repeticao: idempotencia ==' -ForegroundColor Cyan
$beforeAgents = Get-Sha (Join-Path $freshEnv.Codex 'AGENTS.md')
$beforeSkills = Get-TreeShaMap -Path $freshEnv.Skills
$beforeTree = Get-Sha (Join-Path $freshEnv.Codex 'AGENTS.md')
$secondRun = Invoke-Install -TestEnv $freshEnv
Assert-Equal 0 $secondRun.ExitCode 'segunda execucao: exit code 0'
Assert-TextContains $secondRun.Output 'Nada a fazer' 'segunda execucao: nada a fazer'
Assert-Equal $beforeAgents (Get-Sha (Join-Path $freshEnv.Codex 'AGENTS.md')) 'segunda execucao: AGENTS.md estavel'
Assert-True (Test-TreeShaMapEqual -Before $beforeSkills -After (Get-TreeShaMap -Path $freshEnv.Skills)) 'segunda execucao: arvore de skills estavel'

Write-Host '== texto pessoal preservado ao redor do bloco gerenciado ==' -ForegroundColor Cyan
$personalEnv = New-TestEnvironment
$personalOriginal = '# Meu AGENTS' + "`n" + "`n" + 'texto pessoal intocavel' + "`n" + '# fim' + "`n"
New-AgentsFile -CodexRoot $personalEnv.Codex -Text $personalOriginal
$personalRun = Invoke-Install -TestEnv $personalEnv
Assert-Equal 0 $personalRun.ExitCode 'texto pessoal: exit code 0'
$personalResult = Read-Utf8 (Join-Path $personalEnv.Codex 'AGENTS.md')
Assert-TextContains $personalResult 'texto pessoal intocavel' 'texto pessoal preservado'
Assert-TextContains $personalResult '# fim' 'marcador pessoal preservado'
Assert-TextContains $personalResult '<!-- WORKFLOWS_START -->' 'bloco gerenciado adicionado ao final'
Assert-True ($personalResult.IndexOf('texto pessoal intocavel') -lt $personalResult.IndexOf('<!-- WORKFLOWS_START -->')) 'texto pessoal permanece antes do bloco'

Write-Host '== marcadores: incompletos, duplicados e sufixo legado ==' -ForegroundColor Cyan
$markerEnvA = New-TestEnvironment
$markerTextA = '# pessoal' + "`n" + "`n" + '# BEGIN CODEX-WORKFLOWS-KIT' + "`n" + 'conteudo sem fim' + "`n" + 'linha pessoal apos' + "`n"
New-AgentsFile -CodexRoot $markerEnvA.Codex -Text $markerTextA
$markerShaA = Get-Sha (Join-Path $markerEnvA.Codex 'AGENTS.md')
$markerRunA = Invoke-Install -TestEnv $markerEnvA
Assert-Equal 1 $markerRunA.ExitCode 'BEGIN sem END: exit code 1'
Assert-TextContains $markerRunA.Output 'marcadores de kit invalidos' 'BEGIN sem END: problema reportado'
Assert-Equal $markerShaA (Get-Sha (Join-Path $markerEnvA.Codex 'AGENTS.md')) 'BEGIN sem END: arquivo intacto (sem perda)'

$markerEnvB = New-TestEnvironment
New-AgentsFile -CodexRoot $markerEnvB.Codex -Text ('# END CODEX-WORKFLOWS-KIT: runtime' + "`n" + 'pessoal' + "`n")
$markerShaB = Get-Sha (Join-Path $markerEnvB.Codex 'AGENTS.md')
$markerRunB = Invoke-Install -TestEnv $markerEnvB
Assert-Equal 1 $markerRunB.ExitCode 'END sem BEGIN: exit code 1'
Assert-Equal $markerShaB (Get-Sha (Join-Path $markerEnvB.Codex 'AGENTS.md')) 'END sem BEGIN: arquivo intacto'

$markerEnvC = New-TestEnvironment
$markerTextC = '# BEGIN CODEX-WORKFLOWS-KIT: runtime' + "`n" + 'legado-runtime' + "`n" + '# END CODEX-WORKFLOWS-KIT: runtime' + "`n" +
    '# BEGIN CODEX-WORKFLOWS-KIT: agents' + "`n" + 'legado-agents' + "`n" + '# END CODEX-WORKFLOWS-KIT: agents' + "`n" +
    'texto pessoal final' + "`n"
New-AgentsFile -CodexRoot $markerEnvC.Codex -Text $markerTextC
$markerRunC = Invoke-Install -TestEnv $markerEnvC
Assert-Equal 0 $markerRunC.ExitCode 'blocos duplicados sequenciais: exit code 0'
$markerResultC = Read-Utf8 (Join-Path $markerEnvC.Codex 'AGENTS.md')
Assert-True (-not $markerResultC.Contains('legado-runtime')) 'bloco sufixo : runtime removido'
Assert-True (-not $markerResultC.Contains('legado-agents')) 'bloco sufixo : agents removido'
Assert-TextContains $markerResultC 'texto pessoal final' 'texto pessoal apos os blocos preservado'

$markerEnvD = New-TestEnvironment
$markerTextD = '# BEGIN CODEX-WORKFLOWS-KIT: runtime' + "`n" + 'conteudo' + "`n" + '# END CODEX-WORKFLOWS-KIT: agents' + "`n" + 'pessoal' + "`n"
New-AgentsFile -CodexRoot $markerEnvD.Codex -Text $markerTextD
$markerShaD = Get-Sha (Join-Path $markerEnvD.Codex 'AGENTS.md')
$markerRunD = Invoke-Install -TestEnv $markerEnvD
Assert-Equal 1 $markerRunD.ExitCode 'rotulos diferentes: exit code 1'
Assert-Equal $markerShaD (Get-Sha (Join-Path $markerEnvD.Codex 'AGENTS.md')) 'rotulos diferentes: arquivo intacto'

Write-Host '== TOML: scanner sintatico e remocao cirurgica ==' -ForegroundColor Cyan
$tomlEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $tomlEnv.Codex | Out-Null
$tomlOriginal = Read-Utf8 (Join-Path $configRoot 'codex-config.toml')
$tomlExpected = Read-Utf8 (Join-Path $configRoot 'codex-config.expected.toml')
Write-Utf8 (Join-Path $tomlEnv.Codex 'config.toml') $tomlOriginal
$tomlRun = Invoke-Install -TestEnv $tomlEnv
Assert-Equal 0 $tomlRun.ExitCode 'TOML: exit code 0'
$tomlActual = Read-Utf8 (Join-Path $tomlEnv.Codex 'config.toml')
Assert-TextEquals $tomlExpected $tomlActual 'TOML: somente secoes alvo removidas; restante byte-identico'
Assert-TextContains $tomlActual '["mcp_servers.context7"]' 'TOML: tabela com nome citado unico preservada'
Assert-TextContains $tomlActual '[model_providers.deepseek]' 'TOML: provider DeepSeek preservado'
Assert-TextContains $tomlActual '[mcp_servers.codegraph]' 'TOML: codegraph preservado'
Assert-TextContains $tomlActual 'inside [mcp_servers.serena] and ["mcp_servers.context7"]' 'TOML: texto entre aspas multilinha preservado'
Assert-TextContains $tomlActual '[quoted."table.name"]' 'TOML: tabela com segmento citado preservada'
Assert-TextContains $tomlActual "['literal.table']" 'TOML: tabela literal com ponto preservada'
Assert-TextContains $tomlActual ('matrix = [' + "`n" + '  [1, 2],' + "`n" + '  [3, 4],' + "`n" + ']') 'TOML: array multilinha com arrays aninhados preservado'
$tomlBackup = @(Get-ChildItem -LiteralPath $tomlEnv.Backup -Recurse -File -Filter 'config.toml' -ErrorAction SilentlyContinue)
Assert-True ($tomlBackup.Count -ge 1) 'TOML: backup do config.toml criado'
Assert-TextEquals $tomlOriginal (Read-Utf8 $tomlBackup[0].FullName) 'TOML: backup byte-identico ao original'
$tomlSecondRun = Invoke-Install -TestEnv $tomlEnv
Assert-Equal 0 $tomlSecondRun.ExitCode 'TOML: segunda execucao exit code 0'
Assert-TextEquals $tomlExpected (Read-Utf8 (Join-Path $tomlEnv.Codex 'config.toml')) 'TOML: segunda execucao idempotente'
$escapedKeyToml = '[ mcp_servers . "ser\u0065na" ]' + "`n" + 'a = 1' + "`n"
$escapedKeyResult = Remove-TomlSections -Text $escapedKeyToml -Names @('mcp_servers.serena')
Assert-True (-not $escapedKeyResult.Contains('a = 1')) 'TOML: segmento citado com escape unicode casa o alvo'
$crlfToml = "[mcp_servers.serena]`r`ncommand = `"x`"`r`n`r`n[keep]`r`ny = 1`r`n"
$crlfResult = Remove-TomlSections -Text $crlfToml -Names @('mcp_servers.serena')
Assert-TextEquals ("[keep]`r`ny = 1`r`n") $crlfResult 'TOML: remocao preserva fim de linha CRLF'
$emptySegmentThrew = $false
try { $null = Remove-TomlSections -Text ('[a.]' + "`n" + 'x = 1' + "`n") -Names @('z') } catch { $emptySegmentThrew = $true }
Assert-True $emptySegmentThrew 'TOML: chave pontuada com segmento vazio falha fechado'
$lineContinuationThrew = $false
try { $null = Remove-TomlSections -Text ('x = "a\' + "`n" + 'b"' + "`n") -Names @('z') } catch { $lineContinuationThrew = $true }
Assert-True $lineContinuationThrew 'TOML: barra invertida + nova linha em string basica falha fechado'

Write-Host '== TOML com BOM UTF-8 ==' -ForegroundColor Cyan
$bomEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $bomEnv.Codex | Out-Null
$bomToml = ([char]0xFEFF).ToString() + '[mcp_servers.serena]' + "`n" + 'command = "serena"' + "`n" + "`n" + '[keep]' + "`n" + 'y = 1' + "`n"
Write-Utf8 (Join-Path $bomEnv.Codex 'config.toml') $bomToml
$bomRun = Invoke-Install -TestEnv $bomEnv
Assert-Equal 0 $bomRun.ExitCode 'TOML com BOM: exit code 0'
$bomResult = Read-Utf8 (Join-Path $bomEnv.Codex 'config.toml')
Assert-True (-not $bomResult.Contains('serena')) 'TOML com BOM: secao legada na primeira linha removida'
Assert-True ($bomResult.Length -gt 0 -and $bomResult[0] -eq [char]0xFEFF) 'TOML com BOM: BOM preservado apos a edicao'
Assert-TextContains $bomResult '[keep]' 'TOML com BOM: secao pessoal preservada'
Assert-TextContains $bomResult 'y = 1' 'TOML com BOM: valor pessoal preservado'

$bomPersonalEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $bomPersonalEnv.Codex | Out-Null
$bomPersonalToml = ([char]0xFEFF).ToString() + '[personal]' + "`n" + 'x = 1' + "`n"
Write-Utf8 (Join-Path $bomPersonalEnv.Codex 'config.toml') $bomPersonalToml
$bomPersonalSha = Get-Sha (Join-Path $bomPersonalEnv.Codex 'config.toml')
$bomPersonalRun = Invoke-Install -TestEnv $bomPersonalEnv
Assert-Equal 0 $bomPersonalRun.ExitCode 'TOML com BOM e conteudo pessoal: exit code 0'
Assert-Equal $bomPersonalSha (Get-Sha (Join-Path $bomPersonalEnv.Codex 'config.toml')) 'TOML com BOM e conteudo pessoal: arquivo intacto'
Assert-True ((Read-Utf8 (Join-Path $bomPersonalEnv.Codex 'config.toml'))[0] -eq [char]0xFEFF) 'TOML com BOM e conteudo pessoal: BOM preservado'

Write-Host '== TOML: marcador do kit dentro de string multilinha e dado ==' -ForegroundColor Cyan
$docBlock = 'doc = """' + "`n" + '# BEGIN CODEX-WORKFLOWS-KIT: runtime' + "`n" + 'texto [mcp_servers.serena] literal' + "`n" + '# END CODEX-WORKFLOWS-KIT: runtime' + "`n" + '"""'
$literalBlock = "literal = '''" + "`n" + '# BEGIN CODEX-WORKFLOWS-KIT: features' + "`n" + '# END CODEX-WORKFLOWS-KIT: features' + "`n" + "'''"
$tomlStringText = '[notes]' + "`n" + $docBlock + "`n" + $literalBlock + "`n" + "`n" +
    '# BEGIN CODEX-WORKFLOWS-KIT: backend mcp_servers.serena' + "`n" + '[mcp_servers.serena]' + "`n" + 'command = "serena"' + "`n" + '# END CODEX-WORKFLOWS-KIT: backend mcp_servers.serena' + "`n" + "`n" +
    '[keep]' + "`n" + 'y = 1' + "`n"
$tomlStringEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $tomlStringEnv.Codex | Out-Null
Write-Utf8 (Join-Path $tomlStringEnv.Codex 'config.toml') $tomlStringText
$tomlStringRun = Invoke-Install -TestEnv $tomlStringEnv
Assert-Equal 0 $tomlStringRun.ExitCode 'TOML string markers: exit code 0'
$tomlStringResult = Read-Utf8 (Join-Path $tomlStringEnv.Codex 'config.toml')
Assert-True ($tomlStringResult.Contains($docBlock)) 'TOML string markers: string basica multilinha byte-identica'
Assert-True ($tomlStringResult.Contains($literalBlock)) 'TOML string markers: string literal multilinha byte-identica'
Assert-True (-not $tomlStringResult.Contains('backend mcp_servers.serena')) 'TOML string markers: bloco real fora de string removido'
Assert-True (-not $tomlStringResult.Contains('command = "serena"')) 'TOML string markers: secao alvo removida'
Assert-True ($tomlStringResult.Contains('[keep]') -and $tomlStringResult.Contains('y = 1')) 'TOML string markers: conteudo pessoal preservado'

$markerInsideOnlyText = '[notes]' + "`n" + 'doc = """' + "`n" + '# BEGIN CODEX-WORKFLOWS-KIT: runtime' + "`n" + '"""' + "`n"
$markerInsideOnlyEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $markerInsideOnlyEnv.Codex | Out-Null
Write-Utf8 (Join-Path $markerInsideOnlyEnv.Codex 'config.toml') $markerInsideOnlyText
$markerInsideOnlySha = Get-Sha (Join-Path $markerInsideOnlyEnv.Codex 'config.toml')
$markerInsideOnlyRun = Invoke-Install -TestEnv $markerInsideOnlyEnv
Assert-Equal 0 $markerInsideOnlyRun.ExitCode 'TOML marcador incompleto dentro de string: sem erro estrutural'
Assert-True (-not $markerInsideOnlyRun.Output.Contains('Marcador do kit presente')) 'TOML marcador incompleto dentro de string: sem falso positivo'
Assert-Equal $markerInsideOnlySha (Get-Sha (Join-Path $markerInsideOnlyEnv.Codex 'config.toml')) 'TOML marcador incompleto dentro de string: arquivo intacto'

$continuationA = 'doc = """x\' + "`n" + '# BEGIN CODEX-WORKFLOWS-KIT: fake # """' + "`n" + 'real = 1' + "`n"
$continuationEnvA = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $continuationEnvA.Codex | Out-Null
Write-Utf8 (Join-Path $continuationEnvA.Codex 'config.toml') $continuationA
$continuationRunA = Invoke-Install -TestEnv $continuationEnvA
Assert-Equal 0 $continuationRunA.ExitCode 'TOML continuacao LF: config valido processado sem erro estrutural'
Assert-True (-not $continuationRunA.Output.Contains('Marcador')) 'TOML continuacao LF: linha falsa nao tratada como marcador'
Assert-TextEquals $continuationA (Read-Utf8 (Join-Path $continuationEnvA.Codex 'config.toml')) 'TOML continuacao LF: string byte-identica'

$continuationB = 'doc = """x\' + "`n" + '# BEGIN CODEX-WORKFLOWS-KIT: runtime' + "`n" + '# END CODEX-WORKFLOWS-KIT: runtime' + "`n" + '"""' + "`n" + 'real = 1' + "`n"
$continuationEnvB = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $continuationEnvB.Codex | Out-Null
Write-Utf8 (Join-Path $continuationEnvB.Codex 'config.toml') $continuationB
$continuationRunB = Invoke-Install -TestEnv $continuationEnvB
Assert-Equal 0 $continuationRunB.ExitCode 'TOML continuacao LF com par: config valido processado'
Assert-TextEquals $continuationB (Read-Utf8 (Join-Path $continuationEnvB.Codex 'config.toml')) 'TOML continuacao LF com par: marcadores dentro da string ficam como dado'

$continuationC = 'doc = """x\' + "`n" + '"""' + "`n" + '# BEGIN CODEX-WORKFLOWS-KIT: runtime' + "`n" + '# END CODEX-WORKFLOWS-KIT: runtime'
$continuationEnvC = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $continuationEnvC.Codex | Out-Null
Write-Utf8 (Join-Path $continuationEnvC.Codex 'config.toml') $continuationC
$continuationRunC = Invoke-Install -TestEnv $continuationEnvC
Assert-Equal 0 $continuationRunC.ExitCode 'TOML continuacao LF marcador final: exit code 0'
$continuationResultC = Read-Utf8 (Join-Path $continuationEnvC.Codex 'config.toml')
Assert-True (-not $continuationResultC.Contains('CODEX-WORKFLOWS-KIT')) 'TOML continuacao LF marcador final sem newline: reconhecido e removido'
Assert-True ($continuationResultC.Contains('doc = """x\' + "`n" + '"""')) 'TOML continuacao LF marcador final: string preservada'

$continuationD = 'doc = """x\' + "`r`n" + '# BEGIN CODEX-WORKFLOWS-KIT: fake # """' + "`r`n" + 'real = 1' + "`r`n"
$continuationEnvD = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $continuationEnvD.Codex | Out-Null
Write-Utf8 (Join-Path $continuationEnvD.Codex 'config.toml') $continuationD
$continuationRunD = Invoke-Install -TestEnv $continuationEnvD
Assert-Equal 0 $continuationRunD.ExitCode 'TOML continuacao CRLF: consistente com LF'
Assert-TextEquals $continuationD (Read-Utf8 (Join-Path $continuationEnvD.Codex 'config.toml')) 'TOML continuacao CRLF: string byte-identica'

$tomlInvalidEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $tomlInvalidEnv.Codex | Out-Null
Copy-Item -LiteralPath (Join-Path $configRoot 'codex-config-invalid.toml') -Destination (Join-Path $tomlInvalidEnv.Codex 'config.toml') -Force
$tomlInvalidSha = Get-Sha (Join-Path $tomlInvalidEnv.Codex 'config.toml')
$tomlInvalidRun = Invoke-Install -TestEnv $tomlInvalidEnv
Assert-Equal 1 $tomlInvalidRun.ExitCode 'TOML invalido: exit code 1'
Assert-TextContains $tomlInvalidRun.Output 'preservado' 'TOML invalido: problema reportado'
Assert-Equal $tomlInvalidSha (Get-Sha (Join-Path $tomlInvalidEnv.Codex 'config.toml')) 'TOML invalido: arquivo intacto'

$tomlMarkerEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $tomlMarkerEnv.Codex | Out-Null
$tomlMarkerText = '[features]' + "`n" + 'x = 1' + "`n" + "`n" +
    '# BEGIN CODEX-WORKFLOWS-KIT: backend mcp_servers.serena' + "`n" +
    '[mcp_servers.serena]' + "`n" + 'command = "serena"' + "`n" +
    '# END CODEX-WORKFLOWS-KIT: backend mcp_servers.serena' + "`n" + "`n" +
    '[keep]' + "`n" + 'y = 2' + "`n"
Write-Utf8 (Join-Path $tomlMarkerEnv.Codex 'config.toml') $tomlMarkerText
$tomlMarkerRun = Invoke-Install -TestEnv $tomlMarkerEnv
Assert-Equal 0 $tomlMarkerRun.ExitCode 'TOML com marcadores completos: exit code 0'
$tomlMarkerResult = Read-Utf8 (Join-Path $tomlMarkerEnv.Codex 'config.toml')
Assert-True (-not $tomlMarkerResult.Contains('serena')) 'TOML: secao alvo dentro do bloco removida'
Assert-True (-not $tomlMarkerResult.Contains('CODEX-WORKFLOWS-KIT')) 'TOML: linhas de marcador removidas'
Assert-TextContains $tomlMarkerResult 'x = 1' 'TOML: secao pessoal [features] preservada'
Assert-TextContains $tomlMarkerResult 'y = 2' 'TOML: secao pessoal [keep] preservada'

$tomlOrphanEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $tomlOrphanEnv.Codex | Out-Null
$tomlOrphanText = '# BEGIN CODEX-WORKFLOWS-KIT: features' + "`n" + '[features]' + "`n" + 'x = 1' + "`n"
Write-Utf8 (Join-Path $tomlOrphanEnv.Codex 'config.toml') $tomlOrphanText
$tomlOrphanSha = Get-Sha (Join-Path $tomlOrphanEnv.Codex 'config.toml')
$tomlOrphanRun = Invoke-Install -TestEnv $tomlOrphanEnv
Assert-Equal 1 $tomlOrphanRun.ExitCode 'TOML marcador orfao: exit code 1'
Assert-Equal $tomlOrphanSha (Get-Sha (Join-Path $tomlOrphanEnv.Codex 'config.toml')) 'TOML marcador orfao: arquivo intacto'

Write-Host '== OpenCode: JSON e JSONC (comentarios, trailing commas) ==' -ForegroundColor Cyan
$jsoncEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $jsoncEnv.OpenCode | Out-Null
$jsoncOriginal = Read-Utf8 (Join-Path $configRoot 'opencode.jsonc')
Write-Utf8 (Join-Path $jsoncEnv.OpenCode 'opencode.jsonc') $jsoncOriginal
$jsoncRun = Invoke-Install -TestEnv $jsoncEnv
Assert-Equal 0 $jsoncRun.ExitCode 'JSONC: exit code 0'
$jsoncActual = Read-Utf8 (Join-Path $jsoncEnv.OpenCode 'opencode.jsonc')
Assert-TextContains $jsoncActual '// personal comment kept' 'JSONC: comentario de linha preservado'
Assert-TextContains $jsoncActual '/* legacy entries */' 'JSONC: comentario de bloco preservado'
Assert-TextContains $jsoncActual '// mcp block below: remove only the legacy kit entries' 'JSONC: comentario pessoal extra preservado'
Assert-TextContains $jsoncActual '"apiKey": "{env:DEEPSEEK_API_KEY}"' 'JSONC: provider DeepSeek preservado'
Assert-TextContains $jsoncActual '"my-personal"' 'JSONC: MCP pessoal preservado'
Assert-True (-not $jsoncActual.Contains('"serena"')) 'JSONC: chave legada serena removida'
Assert-True (-not $jsoncActual.Contains('"context7"')) 'JSONC: chave legada context7 removida'
Assert-True (-not $jsoncActual.Contains('"codebase-memory-mcp"')) 'JSONC: chave legada codebase-memory-mcp removida'
Assert-True (-not $jsoncActual.Contains('"deepseek-subagent"')) 'JSONC: chave legada deepseek-subagent removida'
Assert-True (-not $jsoncActual.Contains('"subagents"')) 'JSONC: chave legada subagents removida'
Assert-TextContains $jsoncActual '"command": ["C:\\Tools\\codegraph.exe", "serve", "--mcp", "--index=E:\\Repo"]' 'JSONC: comando codegraph preservado exatamente'
Assert-TextContains $jsoncActual '"environment": { "CODEGRAPH_HOME": "E:\\Repo\\.codegraph" }' 'JSONC: environment codegraph preservado exatamente'

$jsonEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $jsonEnv.OpenCode | Out-Null
Copy-Item -LiteralPath (Join-Path $configRoot 'opencode.json') -Destination (Join-Path $jsonEnv.OpenCode 'opencode.json') -Force
$jsonRun = Invoke-Install -TestEnv $jsonEnv
Assert-Equal 0 $jsonRun.ExitCode 'JSON puro: exit code 0'
Assert-TextEquals (Read-Utf8 (Join-Path $configRoot 'opencode.expected.json')) (Read-Utf8 (Join-Path $jsonEnv.OpenCode 'opencode.json')) 'JSON puro: resultado byte-identico ao esperado'
$jsonSecondRun = Invoke-Install -TestEnv $jsonEnv
Assert-Equal 0 $jsonSecondRun.ExitCode 'JSON puro: segunda execucao exit code 0'
Assert-TextEquals (Read-Utf8 (Join-Path $configRoot 'opencode.expected.json')) (Read-Utf8 (Join-Path $jsonEnv.OpenCode 'opencode.json')) 'JSON puro: idempotente'

$jsoncInvalidEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $jsoncInvalidEnv.OpenCode | Out-Null
Copy-Item -LiteralPath (Join-Path $configRoot 'opencode-invalid.jsonc') -Destination (Join-Path $jsoncInvalidEnv.OpenCode 'opencode.jsonc') -Force
$jsoncInvalidSha = Get-Sha (Join-Path $jsoncInvalidEnv.OpenCode 'opencode.jsonc')
$jsoncInvalidRun = Invoke-Install -TestEnv $jsoncInvalidEnv
Assert-Equal 1 $jsoncInvalidRun.ExitCode 'JSONC invalido: exit code 1'
Assert-TextContains $jsoncInvalidRun.Output 'preservado' 'JSONC invalido: problema reportado'
Assert-Equal $jsoncInvalidSha (Get-Sha (Join-Path $jsoncInvalidEnv.OpenCode 'opencode.jsonc')) 'JSONC invalido: arquivo intacto'

$jsoncTrailing = '{"mcp":{"keep":{},"serena":{} }}'
$trailingResult = Remove-JsoncMcpEntries -Text $jsoncTrailing -Keys $legacyMcpKeys
Assert-TextEquals '{"mcp":{"keep":{} }}' $trailingResult.Text 'JSONC: ultima entrada legada removida junto com a virgula'
$jsoncCommentBeforeLast = '{"mcp":{"keep":1,// nota sobre keep' + "`n" + '"serena":{}}}'
$commentResult = Remove-JsoncMcpEntries -Text $jsoncCommentBeforeLast -Keys @('serena')
Assert-TextContains $commentResult.Text '// nota sobre keep' 'JSONC: comentario antes da ultima entrada legada preservado'
Assert-True (-not $commentResult.Text.Contains('serena')) 'JSONC: ultima entrada legada removida mesmo com comentario adjacente'

$unsupportedThrew = $false
try { $null = Remove-JsoncMcpEntries -Text ('{ "mcp": {}, "n": +1 }') -Keys $legacyMcpKeys } catch { $unsupportedThrew = $true }
Assert-True $unsupportedThrew 'JSONC: literal nao suportado falha fechado'

Write-Host '== JSONC: comentario de linha nao engole propriedade seguinte ==' -ForegroundColor Cyan
function Get-JsoncMcpKeys {
    param([string]$Text)
    $rootStart = Get-JsoncWs -Text $Text -Index 0
    $top = @(Get-JsoncObjectMembers -Text $Text -ObjectStart $rootStart)
    $mcp = @($top | Where-Object { $_.Key -ceq 'mcp' })[0]
    return @(@(Get-JsoncObjectMembers -Text $Text -ObjectStart $mcp.ValueStart) | ForEach-Object { $_.Key })
}

$reportShapeLf = '{"mcp": {' + "`n" + ' // comentario' + "`n" + ' "serena": {}, "personal-tool": {}' + "`n" + ' }}'
$reportLf = Remove-JsoncMcpEntries -Text $reportShapeLf -Keys @('serena')
$reportLfKeys = @(Get-JsoncMcpKeys -Text $reportLf.Text)
Assert-True ($reportLfKeys -ccontains 'personal-tool') 'JSONC report LF: personal-tool continua ativo'
Assert-True ($reportLfKeys -cnotcontains 'serena') 'JSONC report LF: serena removida'
Assert-TextContains $reportLf.Text '// comentario' 'JSONC report LF: comentario preservado'
Assert-True ($reportLf.Text.IndexOf('// comentario') -lt $reportLf.Text.IndexOf('"personal-tool"')) 'JSONC report LF: comentario segue antes da propriedade'

$reportShapeCrlf = '{"mcp": {' + "`n" + ' // comentario' + "`r`n" + ' "serena": {}, "personal-tool": {}' + "`r`n" + ' }}'
$reportCrlf = Remove-JsoncMcpEntries -Text $reportShapeCrlf -Keys @('serena')
$reportCrlfKeys = @(Get-JsoncMcpKeys -Text $reportCrlf.Text)
Assert-True ($reportCrlfKeys -ccontains 'personal-tool') 'JSONC report CRLF: personal-tool continua ativo'
Assert-TextContains $reportCrlf.Text '// comentario' 'JSONC report CRLF: comentario preservado'

$sharedLineShape = '{"mcp": {"serena": {}, // c' + "`n" + '"personal-tool": {}}}'
$sharedLine = Remove-JsoncMcpEntries -Text $sharedLineShape -Keys @('serena')
$sharedLineKeys = @(Get-JsoncMcpKeys -Text $sharedLine.Text)
Assert-True ($sharedLineKeys -ccontains 'personal-tool') 'JSONC comentario apos virgula: personal-tool continua ativo'
Assert-TextContains $sharedLine.Text '// c' 'JSONC comentario apos virgula: comentario preservado'

$middleVariant = '{' + "`n" + ' "mcp": {' + "`n" + ' "keep": 1,' + "`n" + ' // comentario' + "`n" + ' "serena": {}, "personal-tool": {}' + "`n" + ' }' + "`n" + '}'
$middleVariantResult = Remove-JsoncMcpEntries -Text $middleVariant -Keys @('serena')
$middleVariantKeys = @(Get-JsoncMcpKeys -Text $middleVariantResult.Text)
Assert-True (($middleVariantKeys -ccontains 'keep') -and ($middleVariantKeys -ccontains 'personal-tool')) 'JSONC vÃ­tima do meio: keep e personal-tool ativos'
Assert-TextContains $middleVariantResult.Text '// comentario' 'JSONC vÃ­tima do meio: comentario preservado'

$orderShape = '{"mcp":{"aaa":1,"serena":{"x":1},"bbb":2,"context7":{"y":2},"ccc":3}}'
$orderResult = Remove-JsoncMcpEntries -Text $orderShape -Keys @('serena', 'context7')
$orderKeys = @(Get-JsoncMcpKeys -Text $orderResult.Text)
Assert-True (($orderKeys -join ',') -ceq 'aaa,bbb,ccc') 'JSONC primeira/meio: membros e ordem preservados'
$orderAgain = Remove-JsoncMcpEntries -Text $orderResult.Text -Keys @('serena', 'context7')
Assert-TextEquals $orderResult.Text $orderAgain.Text 'JSONC primeira/meio: segunda passada idempotente'

$commentShape = '{' + "`n" + '  "mcp": {' + "`n" + '    /* antes */' + "`n" + '    "serena": { "a": 1 }, // depois' + "`n" + '    "keep": { "b": 2 } /* fim */' + "`n" + '  }' + "`n" + '}'
$commentRemoved = Remove-JsoncMcpEntries -Text $commentShape -Keys @('serena')
$commentRemovedKeys = @(Get-JsoncMcpKeys -Text $commentRemoved.Text)
Assert-True ($commentRemovedKeys -ccontains 'keep') 'JSONC comentarios: keep continua ativo'
Assert-TextContains $commentRemoved.Text '/* antes */' 'JSONC comentarios: comentario de bloco antes preservado'
Assert-TextContains $commentRemoved.Text '/* fim */' 'JSONC comentarios: comentario de bloco depois preservado'
Assert-TextContains $commentRemoved.Text '// depois' 'JSONC comentarios: comentario de linha depois preservado'
$commentLines = @($commentRemoved.Text -split "`n")
$commentLine = @($commentLines | Where-Object { $_.Contains('// depois') })
Assert-True (($commentLine.Count -eq 1) -and (-not $commentLine[0].Contains('keep'))) 'JSONC comentarios: comentario nao foi movido para a propriedade seguinte'
$commentAgain = Remove-JsoncMcpEntries -Text $commentRemoved.Text -Keys @('serena')
Assert-TextEquals $commentRemoved.Text $commentAgain.Text 'JSONC comentarios: segunda passada idempotente'

$envConfigEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $envConfigEnv.Codex | Out-Null
$customDir = Join-Path $envConfigEnv.Root 'custom-config'
New-Item -ItemType Directory -Force -Path $customDir | Out-Null
$customPath = Join-Path $customDir 'custom-opencode.json'
Write-Utf8 $customPath ('{"mcp":{"serena":{"type":"local","command":["serena"]},"codegraph":{"type":"local","command":["codegraph","serve","--mcp"]}}}')
$envConfigRun = Invoke-Install -TestEnv $envConfigEnv -OpenCodeConfig $customPath
Assert-Equal 0 $envConfigRun.ExitCode 'OPENCODE_CONFIG: exit code 0'
$customResult = Read-Utf8 $customPath
Assert-TextEquals '{"mcp":{"codegraph":{"type":"local","command":["codegraph","serve","--mcp"]}}}' $customResult 'OPENCODE_CONFIG: legado removido no caminho customizado'
$customBackups = @(Get-ChildItem -LiteralPath $envConfigEnv.Backup -Recurse -File -ErrorAction SilentlyContinue)
Assert-True ($customBackups.Count -ge 1) 'OPENCODE_CONFIG: backup criado para config externa'
$sanitizedBackups = @($customBackups | Where-Object { $_.FullName -match '_abs_' })
Assert-True ($sanitizedBackups.Count -ge 1) 'OPENCODE_CONFIG: caminho externo mapeado para nome sanitizado sob o backup'
foreach ($backupFile in $customBackups) {
    Assert-True ($backupFile.FullName.StartsWith($envConfigEnv.Backup, [StringComparison]::OrdinalIgnoreCase)) 'OPENCODE_CONFIG: backup contido no BackupRoot'
}
$missingConfigEnv = New-TestEnvironment
$missingConfigPath = Join-Path $missingConfigEnv.Root 'inexistente\opencode.json'
$missingConfigRun = Invoke-Install -TestEnv $missingConfigEnv -OpenCodeConfig $missingConfigPath
Assert-Equal 0 $missingConfigRun.ExitCode 'OPENCODE_CONFIG inexistente: exit code 0'
Assert-TextContains $missingConfigRun.Output 'OPENCODE_CONFIG definido mas arquivo inexistente' 'OPENCODE_CONFIG inexistente: observacao reportada'

Write-Host '== aliases legados vs provider DeepSeek e integracoes pessoais ==' -ForegroundColor Cyan
$aliasEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $aliasEnv.Codex | Out-Null
New-Item -ItemType Directory -Force -Path $aliasEnv.OpenCode | Out-Null
$aliasToml = @(
    '[model_providers.deepseek]',
    'name = "DeepSeek pessoal"',
    '',
    '[mcp_servers.deepseek-subagent]',
    'command = "pwsh"',
    '',
    '[mcp_servers.subagents]',
    'command = "subagents"',
    '',
    '[mcp_servers.serena]',
    'command = "serena"',
    '',
    '[mcp_servers.my-personal]',
    'command = "npx"',
    ''
) -join "`n"
Write-Utf8 (Join-Path $aliasEnv.Codex 'config.toml') $aliasToml
$aliasJson = '{"provider":{"deepseek":{"options":{"apiKey":"{env:DEEPSEEK_API_KEY}"}}},"mcp":{"deepseek-subagent":{"type":"local","command":["ds"]},"context7":{"type":"remote","url":"https://x"},"my-personal":{"type":"local","command":["p"]}}}'
Write-Utf8 (Join-Path $aliasEnv.OpenCode 'opencode.json') $aliasJson
$aliasRun = Invoke-Install -TestEnv $aliasEnv
Assert-Equal 0 $aliasRun.ExitCode 'aliases: exit code 0'
$aliasTomlResult = Read-Utf8 (Join-Path $aliasEnv.Codex 'config.toml')
Assert-TextContains $aliasTomlResult '[model_providers.deepseek]' 'aliases: provider DeepSeek preservado no Codex'
Assert-TextContains $aliasTomlResult 'name = "DeepSeek pessoal"' 'aliases: conteudo do provider preservado'
Assert-TextContains $aliasTomlResult '[mcp_servers.my-personal]' 'aliases: MCP pessoal preservado no Codex'
Assert-True (-not $aliasTomlResult.Contains('[mcp_servers.deepseek-subagent]')) 'aliases: deepseek-subagent removido do Codex'
Assert-True (-not $aliasTomlResult.Contains('[mcp_servers.subagents]')) 'aliases: subagents removido do Codex'
$aliasJsonResult = Read-Utf8 (Join-Path $aliasEnv.OpenCode 'opencode.json')
Assert-TextContains $aliasJsonResult '"provider":{"deepseek"' 'aliases: provider DeepSeek preservado no OpenCode'
Assert-TextContains $aliasJsonResult '"my-personal"' 'aliases: MCP pessoal preservado no OpenCode'
Assert-True (-not $aliasJsonResult.Contains('"deepseek-subagent"')) 'aliases: deepseek-subagent removido do OpenCode'
Assert-True (-not $aliasJsonResult.Contains('"context7"')) 'aliases: context7 removido do OpenCode'

Write-Host '== codegraph: comando customizado preservado exatamente ==' -ForegroundColor Cyan
$codegraphEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $codegraphEnv.Codex | Out-Null
New-Item -ItemType Directory -Force -Path $codegraphEnv.OpenCode | Out-Null
$codegraphToml = '[mcp_servers.codegraph]' + "`n" + 'command = "C:\Tools\codegraph.exe"' + "`n" + 'args = ["serve", "--mcp", "--path=E:\Repo"]' + "`n" + "`n" + '[mcp_servers.codegraph.env]' + "`n" + 'CODEGRAPH_HOME = "E:\Repo\.codegraph"' + "`n"
Write-Utf8 (Join-Path $codegraphEnv.Codex 'config.toml') $codegraphToml
$codegraphJson = '{"mcp":{"codegraph":{"type":"local","command":["C:\\Tools\\codegraph.exe","serve","--mcp"],"environment":{"CODEGRAPH_HOME":"E:\\Repo\\.codegraph"},"enabled":true}}}'
Write-Utf8 (Join-Path $codegraphEnv.OpenCode 'opencode.json') $codegraphJson
$codegraphRun = Invoke-Install -TestEnv $codegraphEnv
Assert-Equal 0 $codegraphRun.ExitCode 'codegraph: exit code 0'
Assert-TextEquals $codegraphToml (Read-Utf8 (Join-Path $codegraphEnv.Codex 'config.toml')) 'codegraph Codex: bloco preservado byte a byte'
Assert-TextEquals $codegraphJson (Read-Utf8 (Join-Path $codegraphEnv.OpenCode 'opencode.json')) 'codegraph OpenCode: comando/env preservados byte a byte'

Write-Host '== backup: unicidade e verificabilidade sob o BackupRoot temporario ==' -ForegroundColor Cyan
$backupEnv = New-TestEnvironment
$backupOriginal = '# Pessoal' + "`n" + 'conteudo original' + "`n"
New-AgentsFile -CodexRoot $backupEnv.Codex -Text $backupOriginal
$backupRun1 = Invoke-Install -TestEnv $backupEnv
Assert-Equal 0 $backupRun1.ExitCode 'backup: primeira execucao exit code 0'
$backupDirs1 = @(Get-ChildItem -LiteralPath $backupEnv.Backup -Directory -ErrorAction SilentlyContinue)
Assert-Equal 1 $backupDirs1.Count 'backup: exatamente um diretorio de execucao'
$backedAgents = Join-Path $backupDirs1[0].FullName 'codex\AGENTS.md'
Assert-FileExists $backedAgents 'backup: AGENTS.md presente sob a origem codex'
Assert-TextEquals $backupOriginal (Read-Utf8 $backedAgents) 'backup: conteudo original verificado'
Add-Content -LiteralPath (Join-Path $backupEnv.Codex 'AGENTS.md') -Value 'mudanca posterior' -Encoding UTF8
$backupRun2 = Invoke-Install -TestEnv $backupEnv
Assert-Equal 0 $backupRun2.ExitCode 'backup: segunda execucao exit code 0'
$backupDirs2 = @(Get-ChildItem -LiteralPath $backupEnv.Backup -Directory)
Assert-Equal 2 $backupDirs2.Count 'backup: diretorios unicos por execucao (sem colisao)'
foreach ($dir in $backupDirs2) {
    Assert-True ($dir.FullName.StartsWith($backupEnv.Backup, [StringComparison]::OrdinalIgnoreCase)) 'backup: caminho sob o BackupRoot'

}

Write-Host '== backup: Codex e OpenCode na mesma execucao (sem colisao) ==' -ForegroundColor Cyan
$sameRunEnv = New-TestEnvironment
$codexPersonal = '# CODEX PESSOAL' + "`n" + 'conteudo codex unico' + "`n"
$openCodePersonal = '# OPENCODE PESSOAL' + "`n" + 'conteudo opencode unico' + "`n"
New-AgentsFile -CodexRoot $sameRunEnv.Codex -Text $codexPersonal
New-AgentsFile -CodexRoot $sameRunEnv.OpenCode -Text $openCodePersonal
$sameRun = Invoke-Install -TestEnv $sameRunEnv
Assert-Equal 0 $sameRun.ExitCode 'backup same-run: exit code 0'
$sameRunBackupDirs = @(Get-ChildItem -LiteralPath $sameRunEnv.Backup -Directory -ErrorAction SilentlyContinue)
Assert-Equal 1 $sameRunBackupDirs.Count 'backup same-run: um diretorio de execucao'
$codexBackup = Join-Path $sameRunBackupDirs[0].FullName 'codex\AGENTS.md'
$openCodeBackup = Join-Path $sameRunBackupDirs[0].FullName 'opencode\AGENTS.md'
Assert-FileExists $codexBackup 'backup same-run: copia do Codex existe apos o run inteiro'
Assert-FileExists $openCodeBackup 'backup same-run: copia do OpenCode existe apos o run inteiro'
Assert-TextEquals $codexPersonal (Read-Utf8 $codexBackup) 'backup same-run: conteudo do Codex correto'
Assert-TextEquals $openCodePersonal (Read-Utf8 $openCodeBackup) 'backup same-run: conteudo do OpenCode correto'
Assert-FileMissing (Join-Path $sameRunBackupDirs[0].FullName 'AGENTS.md') 'backup same-run: sem colisao na raiz do backup'

$previousBackupDir = $script:backupDir
$collisionRoot = Join-Path $functionRoot 'backup-collision'
$script:backupDir = $collisionRoot
$collisionSource = Join-Path $functionRoot 'collision-source.txt'
Write-Utf8 $collisionSource 'versao A'
Backup-Path $collisionSource
Write-Utf8 $collisionSource 'versao B'
$collisionThrew = $false
try { Backup-Path $collisionSource } catch { $collisionThrew = $true }
Assert-True $collisionThrew 'backup: colisao com conteudo diferente falha fechado'
$collisionFiles = @(Get-ChildItem -LiteralPath $collisionRoot -Recurse -File)
Assert-Equal 1 $collisionFiles.Count 'backup: colisao nao cria copia extra'
$script:backupDir = $previousBackupDir

Write-Host '== skills legadas: remocao somente com procedencia ==' -ForegroundColor Cyan
$unprovenEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path (Join-Path $unprovenEnv.Skills 'mcp-foundation') | Out-Null
Write-Utf8 (Join-Path $unprovenEnv.Skills 'mcp-foundation\SKILL.md') 'conteudo sem procedencia'
$unprovenRun = Invoke-Install -TestEnv $unprovenEnv
Assert-Equal 0 $unprovenRun.ExitCode 'skill sem procedencia: exit code 0'
Assert-FileExists (Join-Path $unprovenEnv.Skills 'mcp-foundation\SKILL.md') 'skill sem procedencia: preservada'
Assert-TextContains $unprovenRun.Output 'sem procedencia' 'skill sem procedencia: reportada como nao comprovada'

$provenEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path (Join-Path $provenEnv.Skills 'mcp-foundation') | Out-Null
Copy-Item -LiteralPath (Join-Path $legacySkillFixture 'SKILL.md') -Destination (Join-Path $provenEnv.Skills 'mcp-foundation\SKILL.md') -Force
$provenRun = Invoke-Install -TestEnv $provenEnv
Assert-Equal 0 $provenRun.ExitCode 'skill com marcador do kit: exit code 0'
Assert-FileMissing (Join-Path $provenEnv.Skills 'mcp-foundation\SKILL.md') 'skill com marcador do kit: removida'
Assert-TextContains $provenRun.Output 'Skill legada removida' 'skill com marcador do kit: mudanca reportada'
Assert-True ((Get-ChildItem -LiteralPath $provenEnv.Backup -Recurse -File -Filter 'SKILL.md' -ErrorAction SilentlyContinue).Count -ge 1) 'skill removida: backup criado'

$stateEnv = New-TestEnvironment
$stateDir = Join-Path $stateEnv.Codex 'codex-workflows-kit'
New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stateEnv.Skills 'codebase-memory-mcp') | Out-Null
$stateSkillFile = Join-Path $stateEnv.Skills 'codebase-memory-mcp\SKILL.md'
Write-Utf8 $stateSkillFile 'conteudo listado no estado legado'
$stateJson = @{ schemaVersion = 6; files = @(@{ path = $stateSkillFile; sha256 = 'AB' }) } | ConvertTo-Json -Depth 5
Write-Utf8 (Join-Path $stateDir 'install-state.json') $stateJson
$stateRun = Invoke-Install -TestEnv $stateEnv
Assert-Equal 0 $stateRun.ExitCode 'state com procedencia: exit code 0'
Assert-FileMissing $stateSkillFile 'state com procedencia: skill removida'
Assert-FileMissing $stateDir 'state com procedencia: diretorio de estado legado removido'
Assert-TextContains $stateRun.Output 'Skill legada removida' 'state com procedencia: mudanca reportada'

Write-Host '== escopo: Gemini e outros apps intocados ==' -ForegroundColor Cyan
$geminiEnv = New-TestEnvironment
$geminiSkill = Join-Path $geminiEnv.Root 'gemini\config\skills\mcp-foundation\SKILL.md'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $geminiSkill) | Out-Null
Write-Utf8 $geminiSkill 'skill gemini pessoal'
$geminiMd = Join-Path $geminiEnv.Root 'gemini\config\GEMINI.md'
Write-Utf8 $geminiMd '# GEMINI pessoal'
$geminiRun = Invoke-Install -TestEnv $geminiEnv
Assert-Equal 0 $geminiRun.ExitCode 'gemini: exit code 0'
Assert-FileExists $geminiSkill 'gemini: skill homonima preservada'
Assert-TextEquals '# GEMINI pessoal' (Read-Utf8 $geminiMd) 'gemini: GEMINI.md intocado'

Write-Host '== nenhuma escrita fora dos roots fornecidos (canario) ==' -ForegroundColor Cyan
$canaryEnv = New-TestEnvironment
$canaryA = Join-Path $canaryEnv.Root 'canary.txt'
$canaryB = Join-Path $canaryEnv.Root 'fora-dos-roots.txt'
Write-Utf8 $canaryA 'canario A'
Write-Utf8 $canaryB 'canario B'
$canaryShaA = Get-Sha $canaryA
$canaryShaB = Get-Sha $canaryB
$canaryRun = Invoke-Install -TestEnv $canaryEnv
Assert-Equal 0 $canaryRun.ExitCode 'canario: exit code 0'
Assert-Equal $canaryShaA (Get-Sha $canaryA) 'canario A intacto'
Assert-Equal $canaryShaB (Get-Sha $canaryB) 'canario B intacto'
$expectedEntries = @('repo', 'backups', 'skills', 'codex', 'opencode', 'canary.txt', 'fora-dos-roots.txt')
$unexpected = @(Get-ChildItem -LiteralPath $canaryEnv.Root | Where-Object { $expectedEntries -notcontains $_.Name })
Assert-Equal 0 $unexpected.Count 'canario: nenhum artefato inesperado fora dos roots'

Write-Host '== preflight: fonte invalida falha antes de qualquer escrita ==' -ForegroundColor Cyan
$preflightEnv = New-TestEnvironment
Remove-Item -LiteralPath (Join-Path $preflightEnv.Repo 'AGENTS.md') -Force
$preflightRun = Invoke-Install -TestEnv $preflightEnv
Assert-Equal 1 $preflightRun.ExitCode 'preflight: exit code 1'
Assert-TextContains $preflightRun.Output 'AGENTS.md ausente no repositorio' 'preflight: erro claro na fonte'
Assert-FileMissing (Join-Path $preflightEnv.Skills 'workflows\SKILL.md') 'preflight: nenhuma skill copiada'
Assert-FileMissing (Join-Path $preflightEnv.Codex 'AGENTS.md') 'preflight: nenhum AGENTS.md criado'

Write-Host '== configs nao-UTF8: falha fechada sem escrita ==' -ForegroundColor Cyan
$binaryEnv = New-TestEnvironment
New-Item -ItemType Directory -Force -Path $binaryEnv.Codex | Out-Null
[IO.File]::WriteAllBytes((Join-Path $binaryEnv.Codex 'config.toml'), [byte[]]@(0x5B, 0x6D, 0xFF, 0xFE, 0x5D))
$binarySha = Get-Sha (Join-Path $binaryEnv.Codex 'config.toml')
$binaryRun = Invoke-Install -TestEnv $binaryEnv
Assert-Equal 1 $binaryRun.ExitCode 'config nao-UTF8: exit code 1'
Assert-TextContains $binaryRun.Output 'ilegivel' 'config nao-UTF8: problema reportado'
Assert-Equal $binarySha (Get-Sha (Join-Path $binaryEnv.Codex 'config.toml')) 'config nao-UTF8: arquivo intacto'

Complete-Tests -Suite 'install.tests'
