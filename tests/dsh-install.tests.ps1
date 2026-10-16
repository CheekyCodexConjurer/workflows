#Requires -Version 5.1
# Suite for scripts/install-dsh.ps1. Every run uses isolated temporary directories;
# the real HOME and ~/.dsh are never touched.
. "$PSScriptRoot\Common.ps1"

$ErrorActionPreference = 'Stop'

$repoRoot      = Split-Path -Parent $PSScriptRoot
$installer     = Join-Path $repoRoot 'scripts\install-dsh.ps1'
$powerShellExe = Join-Path $PSHOME 'powershell.exe'
$skillsNames   = @('workflows', 'codegraph', 'evidence-first')

# Sentinela do HOME/.dsh real: nada nesta suite pode tocar o ambiente real.
$realDshDesktopPatch = Join-Path $HOME '.dsh\profiles\desktop\cordis.patch.yml'
$realDshDesktopSha   = if (Test-Path -LiteralPath $realDshDesktopPatch -PathType Leaf) {
    (Get-FileHash -LiteralPath $realDshDesktopPatch -Algorithm SHA256).Hash
} else { $null }

function Read-Utf8 {
    param([Parameter(Mandatory)][string]$Path)
    return [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($Path))
}

function Write-Utf8 {
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$Text)
    $parent = Split-Path -Parent $Path
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Force -Path $parent | Out-Null
    }
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-Sha {
    param([Parameter(Mandatory)][string]$Path)
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}

function Get-TreeShaMap {
    param([Parameter(Mandatory)][string]$Path)
    $map = @{}
    if (-not (Test-Path -LiteralPath $Path)) { return $map }
    $base = (Resolve-Path -LiteralPath $Path).ProviderPath.TrimEnd('\')
    foreach ($file in @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue)) {
        $map[$file.FullName.Substring($base.Length)] = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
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

function New-DshTestEnv {
    param([string]$Name = 'dsh-install')
    $root = New-TempRoot -Name $Name
    return [pscustomobject]@{
        Root   = $root
        Repo   = $repoRoot
        Dsh    = Join-Path $root 'dsh'
        Skills = Join-Path $root 'skills'
        Backup = Join-Path $root 'backups'
    }
}

function Invoke-DshInstaller {
    param(
        [Parameter(Mandatory)]$TestEnv,
        [hashtable]$RootOverrides,
        [string[]]$ExtraArgs = @(),
        [switch]$DryRun
    )
    $roots = @{
        RepoRoot   = $TestEnv.Repo
        DshRoot    = $TestEnv.Dsh
        SkillsRoot = $TestEnv.Skills
        BackupRoot = $TestEnv.Backup
    }
    if ($PSBoundParameters.ContainsKey('RootOverrides')) {
        foreach ($k in @($RootOverrides.Keys)) { $roots[$k] = $RootOverrides[$k] }
    }
    $arguments = @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $installer,
        '-RepoRoot', $roots['RepoRoot'],
        '-DshRoot', $roots['DshRoot'],
        '-SkillsRoot', $roots['SkillsRoot'],
        '-BackupRoot', $roots['BackupRoot']
    )
    if ($DryRun) { $arguments += '-DryRun' }
    $arguments += $ExtraArgs
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $powerShellExe @arguments 2>&1 | Out-String
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prev
    }
    return [pscustomobject]@{ Output = $output; ExitCode = $code }
}

# 1. Fresh install in temp dir
Write-Host '== 1. instalacao limpa em diretorio temporario =='
$envFresh = New-DshTestEnv -Name 'dsh-fresh'
$runFresh = Invoke-DshInstaller -TestEnv $envFresh
Assert-Equal 0 $runFresh.ExitCode ("fresh install: exit 0 ({0})" -f ($runFresh.Output.Trim() -split "`n")[-1])
Assert-True (-not (Test-Path -LiteralPath $envFresh.Backup)) 'fresh install: nenhum backup criado quando nada existia'

$freshAgents = Join-Path $envFresh.Dsh 'AGENTS.md'
Assert-FileExists -Path $freshAgents -Message 'fresh install: AGENTS.md criado em DshRoot'
$freshAgentsText = Read-Utf8 -Path $freshAgents
Assert-TextContains $freshAgentsText '<!-- WORKFLOWS_START -->' 'fresh install: marcador WORKFLOWS_START presente'
Assert-TextContains $freshAgentsText '<!-- WORKFLOWS_END -->' 'fresh install: marcador WORKFLOWS_END presente'

foreach ($name in $skillsNames) {
    $srcMap = Get-TreeShaMap -Path (Join-Path $repoRoot ".agents\skills\$name")
    Assert-True (Test-TreeShaMapEqual $srcMap (Get-TreeShaMap -Path (Join-Path $envFresh.Skills $name))) "fresh install: skill $name sincronizada em SkillsRoot"
    Assert-True (Test-TreeShaMapEqual $srcMap (Get-TreeShaMap -Path (Join-Path $envFresh.Dsh "skills\$name"))) "fresh install: skill $name sincronizada em DshRoot\skills"
}

$wfPatch = Join-Path $envFresh.Dsh 'profiles\workflows\cordis.patch.yml'
Assert-FileExists -Path $wfPatch -Message 'fresh install: cordis.patch.yml criado no perfil workflows'
Assert-FileExists -Path (Join-Path $envFresh.Dsh 'profiles\workflows\package.json') -Message 'fresh install: package.json criado no perfil workflows'
Assert-FileExists -Path (Join-Path $envFresh.Dsh 'profiles\workflows\cordis.yml') -Message 'fresh install: cordis.yml criado no perfil workflows'
$wfPatchText = Read-Utf8 -Path $wfPatch
Assert-TextContains $wfPatchText '# BEGIN WORKFLOWS-DSH' 'fresh install: marcador inicial WORKFLOWS-DSH'
Assert-TextContains $wfPatchText '# END WORKFLOWS-DSH' 'fresh install: marcador final WORKFLOWS-DSH'
Assert-TextContains $wfPatchText 'id: mcp-codegraph' 'fresh install: mcp-codegraph configurado'
Assert-TextContains $wfPatchText '@deepseek-ai/dsh-mcp-client' 'fresh install: cliente MCP oficial configurado'
Assert-TextContains $wfPatchText 'id: workflows-guard' 'fresh install: workflows-guard configurado'
$expectedPluginPath = ((Join-Path $envFresh.Dsh 'skills\workflows\scripts\dsh-plugin.mjs') -replace '\\', '/')
Assert-TextContains $wfPatchText $expectedPluginPath 'fresh install: caminho do dsh-plugin.mjs normalizado com forward slashes'

# 1b. A frente revisora somente-leitura: a SEGUNDA instancia da ferramenta subagent, com mascara.
# `restrict()` LANCA em nome que a instalacao nao registra, entao a lista so pode conter nomes que o
# bundle registra; e ela PRECISA negar tambem a delegacao, porque um filho mascarado que ainda ve
# `subagent` produz um neto sem mascara que RECUPERA escrita (medido no runtime instalado).
Assert-TextContains $wfPatchText 'id: workflows-reviewer' 'fresh install: instancia do revisor emitida'
Assert-TextContains $wfPatchText '@deepseek-ai/dsh-tool-subagent' 'fresh install: revisor usa a ferramenta embutida de subagente'
Assert-TextContains $wfPatchText 'toolName: subagent_readonly' 'fresh install: revisor registra toolName proprio'
Assert-TextContains $wfPatchText 'toolFilter:' 'fresh install: revisor declara mascara de ferramentas'
$denyBlock = [regex]::Match($wfPatchText, '(?ms)toolFilter:\s*\r?\n\s*deny:\s*(?<items>(?:\r?\n\s*- \w+)+)')
Assert-True $denyBlock.Success 'fresh install: bloco deny da mascara presente e nao vazio'
$denyNames = @([regex]::Matches($denyBlock.Groups['items'].Value, '-\s*(\w+)') | ForEach-Object { $_.Groups[1].Value })
# Escrita/execucao: sem isso "somente-leitura" nao vale.
foreach ($tool in @('write', 'edit', 'pwsh')) {
    Assert-True ($denyNames -contains $tool) "fresh install: mascara nega escrita/execucao ($tool)"
}
# Delegacao: sem isso a frente produz um descendente com escrita (vazamento medido).
foreach ($tool in @('subagent', 'subagent_fork', 'workflow', 'subagent_readonly')) {
    Assert-True ($denyNames -contains $tool) "fresh install: mascara nega delegacao ($tool)"
}
# Nomes proibidos: `run_code` e RESERVADO por restrict(), e os demais nao existem neste bundle —
# nomear qualquer um deles faria restrict() lancar e quebraria TODA delegacao do revisor.
foreach ($tool in @('run_code', 'apply_patch', 'notebook_edit', 'str_replace_editor', 'bash', 'cmd', 'terminal')) {
    Assert-True (-not ($denyNames -contains $tool)) "fresh install: mascara NAO nomeia ferramenta invalida ($tool)"
}
Assert-True ($denyNames.Count -gt 0) 'fresh install: lista de nomes negados legivel'

# 2. Existing desktop profile + credentials isolation + SHA-256 backup
Write-Host '== 2. perfil desktop existente, backup SHA-256 e isolamento de credenciais =='
$envExisting = New-DshTestEnv -Name 'dsh-existing'
$credFile = Join-Path $envExisting.Dsh '.credentials.yaml'
$anonFile = Join-Path $envExisting.Dsh '.anonymous-user-id'
$credContent = "providers:`n  open-design:`n    apiKey: sk-secret-do-not-touch-12345`n"
Write-Utf8 -Path $credFile -Text $credContent
Write-Utf8 -Path $anonFile -Text "anon-uuid-999`n"
$credShaBefore = Get-Sha -Path $credFile
$anonShaBefore = Get-Sha -Path $anonFile

$customDesktopPatch = @"
# Your patch layer for this dsh profile:
- id: ui-chat
  name: "@deepseek-ai/dsh-client-ui-chat"
  config:
    transcriptView: standard
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      open-design:
        apiKeyEnv: OPEN_DESIGN_API_KEY
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: open-design
    model: deepseek-v4.1-flash
"@
$desktopPatchPath = Join-Path $envExisting.Dsh 'profiles\desktop\cordis.patch.yml'
Write-Utf8 -Path $desktopPatchPath -Text $customDesktopPatch
$desktopShaBefore = Get-Sha -Path $desktopPatchPath

$personalAgents = "# Minhas instrucoes pessoais DSH`n- manter intacto`n"
$existingAgentsPath = Join-Path $envExisting.Dsh 'AGENTS.md'
Write-Utf8 -Path $existingAgentsPath -Text $personalAgents
$agentsShaBefore = Get-Sha -Path $existingAgentsPath

$staleSkillFile = Join-Path $envExisting.Dsh 'skills\workflows\SKILL.md'
Write-Utf8 -Path $staleSkillFile -Text "# versao obsoleta em ~/.dsh/skills`n"
$staleSkillSha = Get-Sha -Path $staleSkillFile

$runExisting = Invoke-DshInstaller -TestEnv $envExisting
Assert-Equal 0 $runExisting.ExitCode 'existing desktop: exit 0'
Assert-TextContains $runExisting.Output 'Backup:' 'existing desktop: backup reportado'

# Verify credentials were never modified or backed up
Assert-Equal $credShaBefore (Get-Sha -Path $credFile) 'credenciais: .credentials.yaml intocado byte a byte'
Assert-Equal $anonShaBefore (Get-Sha -Path $anonFile) 'credenciais: .anonymous-user-id intocado byte a byte'
$backupDirs = @(Get-ChildItem -LiteralPath $envExisting.Backup -Directory -ErrorAction SilentlyContinue)
Assert-Equal 1 $backupDirs.Count 'backup: exatamente 1 diretorio de backup criado'
if ($backupDirs.Count -eq 1) {
    $bDir = $backupDirs[0].FullName
    $backedFiles = @(Get-ChildItem -LiteralPath $bDir -Recurse -File -Force)
    Assert-Equal 0 @($backedFiles | Where-Object { $_.Name -match 'credential|secret|token|anonymous' }).Count 'credenciais: zero arquivos sensiveis no backup'
    Assert-Equal $desktopShaBefore (Get-Sha -Path (Join-Path $bDir 'dsh\profiles\desktop\cordis.patch.yml')) 'backup: SHA-256 do cordis.patch.yml original verificado'
    Assert-Equal $agentsShaBefore (Get-Sha -Path (Join-Path $bDir 'dsh\AGENTS.md')) 'backup: SHA-256 do AGENTS.md original verificado'
    Assert-Equal $staleSkillSha (Get-Sha -Path (Join-Path $bDir 'dsh\skills\workflows\SKILL.md')) 'backup: SHA-256 da skill antiga em dsh\skills verificado'
}

# Verify custom entries preserved in both desktop and workflows profiles
foreach ($patchFile in @($desktopPatchPath, (Join-Path $envExisting.Dsh 'profiles\workflows\cordis.patch.yml'))) {
    $patchedText = Read-Utf8 -Path $patchFile
    Assert-TextContains $patchedText 'id: llm-pi-ai' "preservacao: llm-pi-ai mantido em $patchFile"
    Assert-TextContains $patchedText 'id: agent-default-model' "preservacao: agent-default-model mantido em $patchFile"
    Assert-TextContains $patchedText 'deepseek-v4.1-flash' "preservacao: modelo customizado mantido em $patchFile"
    Assert-TextContains $patchedText 'id: mcp-codegraph' "patch: mcp-codegraph presente em $patchFile"
    Assert-TextContains $patchedText 'id: workflows-guard' "patch: workflows-guard presente em $patchFile"
    Assert-True (-not $patchedText.Contains('sk-secret-do-not-touch')) "credenciais: segredo ausente de $patchFile"
}
$updatedAgentsText = Read-Utf8 -Path $existingAgentsPath
Assert-True ($updatedAgentsText.StartsWith($personalAgents.TrimEnd())) 'preservacao: texto pessoal do AGENTS.md mantido antes do bloco'

# 3. Second run idempotency
Write-Host '== 3. segunda execucao idempotente =='
$dshMapBefore = Get-TreeShaMap -Path $envExisting.Dsh
$skillsMapBefore = Get-TreeShaMap -Path $envExisting.Skills
$runIdem = Invoke-DshInstaller -TestEnv $envExisting
Assert-Equal 0 $runIdem.ExitCode 'idempotencia: exit 0'
Assert-TextContains $runIdem.Output 'Nada a fazer; DSH ja sincronizado.' 'idempotencia: declara Nada a fazer'
Assert-Equal 1 @(Get-ChildItem -LiteralPath $envExisting.Backup -Directory -ErrorAction SilentlyContinue).Count 'idempotencia: nenhum diretorio de backup novo criado'
Assert-True (Test-TreeShaMapEqual $dshMapBefore (Get-TreeShaMap -Path $envExisting.Dsh)) 'idempotencia: DshRoot byte-identico'
Assert-True (Test-TreeShaMapEqual $skillsMapBefore (Get-TreeShaMap -Path $envExisting.Skills)) 'idempotencia: SkillsRoot byte-identico'

# 4. -DryRun makes zero changes on disk
Write-Host '== 4. -DryRun nao altera nada no disco =='
$envDry = New-DshTestEnv -Name 'dsh-dry'
$rootMapBefore = Get-TreeShaMap -Path $envDry.Root
$runDry = Invoke-DshInstaller -TestEnv $envDry -DryRun
Assert-Equal 0 $runDry.ExitCode 'dryrun: exit 0'
Assert-TextContains $runDry.Output '[DryRun]' 'dryrun: mudancas planejadas reportadas'
Assert-True (-not (Test-Path -LiteralPath $envDry.Dsh)) 'dryrun: DshRoot nao criado'
Assert-True (-not (Test-Path -LiteralPath $envDry.Skills)) 'dryrun: SkillsRoot nao criado'
Assert-True (-not (Test-Path -LiteralPath $envDry.Backup)) 'dryrun: BackupRoot nao criado'
Assert-True (Test-TreeShaMapEqual $rootMapBefore (Get-TreeShaMap -Path $envDry.Root)) 'dryrun: zero escritas no disco'

# 4b. ledgerFile explicito: o plugin recebe o livro da tarefa (escopo por tarefa fiscalizavel)
Write-Host '== 4b. ledgerFile e propagado ao config do plugin workflows-guard =='
$envLedger = New-DshTestEnv -Name 'dsh-ledger'
$ledgerPath = Join-Path $envLedger.Root 'tarefa\livro.json'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ledgerPath) | Out-Null
Write-Utf8 -Path $ledgerPath -Text "{`"schema`":1}`n"
# Perfil desktop pre-existente: ele serve TODAS as sessoes, entao nao pode receber o pino de uma tarefa.
$desktopPatchSeed = Join-Path $envLedger.Dsh 'profiles\desktop\cordis.patch.yml'
Write-Utf8 -Path $desktopPatchSeed -Text "# patch pessoal`n[]`n"
$runLedger = Invoke-DshInstaller -TestEnv $envLedger -ExtraArgs @('-LedgerFile', $ledgerPath)
Assert-Equal 0 $runLedger.ExitCode 'ledgerFile: exit 0'
$ledgerPatchText = Read-Utf8 -Path (Join-Path $envLedger.Dsh 'profiles\workflows\cordis.patch.yml')
$expectedLedger = ($ledgerPath -replace '\\', '/')
Assert-TextContains $ledgerPatchText ('ledgerFile: "{0}"' -f $expectedLedger) 'ledgerFile: caminho normalizado presente no config do plugin'
Assert-TextContains $ledgerPatchText 'id: workflows-guard' 'ledgerFile: bloco do plugin preservado'
$desktopPatchText = Read-Utf8 -Path $desktopPatchSeed
Assert-TextContains $desktopPatchText 'id: workflows-guard' 'ledgerFile: bloco do plugin presente no perfil desktop'
Assert-True (-not $desktopPatchText.Contains('ledgerFile')) 'ledgerFile: pino NAO pode ir para o perfil desktop (serve todas as sessoes)'

# ledgerFile relativo e recusado antes de escrever (config insegura falha fechado)
$envLedgerBad = New-DshTestEnv -Name 'dsh-ledger-bad'
$runLedgerBad = Invoke-DshInstaller -TestEnv $envLedgerBad -ExtraArgs @('-LedgerFile', 'relativo/livro.json')
Assert-True ($runLedgerBad.ExitCode -ne 0) 'ledgerFile relativo: exit != 0'
Assert-TextContains $runLedgerBad.Output 'LedgerFile precisa ser caminho absoluto' 'ledgerFile relativo: erro claro'
Assert-True (-not (Test-Path -LiteralPath $envLedgerBad.Dsh)) 'ledgerFile relativo: nada escrito em DshRoot'

# ledgerFile inexistente trava escrita/terminal nos modos executores; recusar na instalacao
$envLedgerMissing = New-DshTestEnv -Name 'dsh-ledger-missing'
$missingLedger = Join-Path $envLedgerMissing.Root 'tarefa\nao-existe.json'
$runLedgerMissing = Invoke-DshInstaller -TestEnv $envLedgerMissing -ExtraArgs @('-LedgerFile', $missingLedger)
Assert-True ($runLedgerMissing.ExitCode -ne 0) 'ledgerFile inexistente: exit != 0'
Assert-TextContains $runLedgerMissing.Output 'LedgerFile inexistente' 'ledgerFile inexistente: erro claro'
Assert-True (-not (Test-Path -LiteralPath $envLedgerMissing.Dsh)) 'ledgerFile inexistente: nada escrito em DshRoot'

# 5. Overlapping roots fail closed before writing anything
Write-Host '== 5. sobreposicao de raizes falha fechado antes de qualquer escrita =='
$envOverlap = New-DshTestEnv -Name 'dsh-overlap'
$runOverlap1 = Invoke-DshInstaller -TestEnv $envOverlap -RootOverrides @{ SkillsRoot = $envOverlap.Repo }
Assert-True ($runOverlap1.ExitCode -ne 0) 'overlap SkillsRoot=RepoRoot: exit != 0'
Assert-TextContains $runOverlap1.Output 'SkillsRoot e RepoRoot nao podem ser iguais' 'overlap SkillsRoot=RepoRoot: erro claro'
Assert-True (-not (Test-Path -LiteralPath $envOverlap.Dsh)) 'overlap SkillsRoot=RepoRoot: nada escrito em DshRoot'

$insideBackup = Join-Path $envOverlap.Dsh 'backups-inside'
$runOverlap2 = Invoke-DshInstaller -TestEnv $envOverlap -RootOverrides @{ BackupRoot = $insideBackup }
Assert-True ($runOverlap2.ExitCode -ne 0) 'overlap BackupRoot dentro de DshRoot: exit != 0'
Assert-TextContains $runOverlap2.Output 'BackupRoot nao pode ser igual a nem estar dentro de' 'overlap BackupRoot dentro de DshRoot: erro claro'
Assert-True (-not (Test-Path -LiteralPath $insideBackup)) 'overlap BackupRoot dentro de DshRoot: backup nao criado'

if ($null -ne $realDshDesktopSha) {
    Assert-Equal $realDshDesktopSha (Get-Sha -Path $realDshDesktopPatch) 'HOME real: ~/.dsh/profiles/desktop/cordis.patch.yml intocado'
}

Complete-Tests -Suite 'dsh-install'
