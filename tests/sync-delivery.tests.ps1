#Requires -Version 5.1
# Suite for scripts/sync-delivery.ps1 and scripts/install-git-hooks.ps1.
# Every run uses fresh temp roots (distribution, codex, hermes home, backup) and a
# minimal fixture repository (copy of the real skills with a marker file, copied
# AGENTS.md with a marker comment, `git init` + initial commit) so -RepoRoot can be
# exercised against a fake repo. The real HOME is never a destination: the AHK
# target is never exercised (all runs pass -SkipAhk) and the hook run passes the
# temp roots through $WORKFLOWS_SYNC_ARGS.
# The hook queueing scenarios use a gate-controlled sync stub inside the fixture
# repo (never the real sync) and only read/write inside it.
. "$PSScriptRoot\Common.ps1"

$ErrorActionPreference = 'Stop'

$repoRoot       = Split-Path -Parent $PSScriptRoot
$syncScript     = Join-Path $repoRoot 'scripts\sync-delivery.ps1'
$hooksInstaller = Join-Path $repoRoot 'scripts\install-git-hooks.ps1'
$hookTemplate   = Join-Path $repoRoot 'scripts\hooks\post-commit'
$hermesFixture  = Join-Path $repoRoot 'tests\fixtures\hermes\config.yaml'
$powerShellExe  = Join-Path $PSHOME 'powershell.exe'
$skillsNames    = @('workflows', 'codegraph', 'evidence-first')

# Sentinela do HOME real: nada nesta suite pode alcancar estas raizes.
$realCodexAgents  = Join-Path $HOME '.codex\AGENTS.md'
$realDistVersion  = Join-Path $HOME '.agents\skills\version.json'
$realBackupsRoot  = Join-Path $HOME '.workflows-backups'
$realCodexSha     = $null
if (Test-Path -LiteralPath $realCodexAgents -PathType Leaf) { $realCodexSha = (Get-FileHash -LiteralPath $realCodexAgents -Algorithm SHA256).Hash }
$realDistVersionSha = $null
if (Test-Path -LiteralPath $realDistVersion -PathType Leaf) { $realDistVersionSha = (Get-FileHash -LiteralPath $realDistVersion -Algorithm SHA256).Hash }
$realBackupsCount = @(Get-ChildItem -LiteralPath $realBackupsRoot -Directory -ErrorAction SilentlyContinue).Count

function Read-Utf8 {
    param([Parameter(Mandatory)][string]$Path)
    return [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($Path))
}

function Write-Utf8 {
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$Text)
    $parent = Split-Path -Parent $Path
    if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-Sha {
    param([Parameter(Mandatory)][string]$Path)
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}

function Get-TreeShaMap {
    param([Parameter(Mandatory)][string]$Path)
    $map = @{}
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

# Implementacao independente do manifesto/hash do script: contrato do version.json.
function Get-TreeManifestTest {
    param([Parameter(Mandatory)][string]$Path)
    $base = (Resolve-Path -LiteralPath $Path).ProviderPath.TrimEnd('\')
    $lines = [System.Collections.Generic.List[string]]::new()
    foreach ($file in @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force)) {
        $relative = $file.FullName.Substring($base.Length).TrimStart('\').Replace('\', '/')
        $lines.Add("$relative $((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant())")
    }
    $arr = [string[]]$lines.ToArray()
    [Array]::Sort($arr, [System.StringComparer]::Ordinal)
    return (($arr -join "`n") + "`n")
}

function Get-TreeShaTest {
    param([Parameter(Mandatory)][string]$Path)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes((Get-TreeManifestTest -Path $Path)))
    } finally {
        $sha.Dispose()
    }
    return ([BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Invoke-Native {
    param([Parameter(Mandatory)][string]$Command, [string[]]$Arguments = @())
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $Command @Arguments 2>&1 | Out-String
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    return [pscustomobject]@{ Output = $output; ExitCode = $code }
}

function Get-FixtureValue {
    param([Parameter(Mandatory)][string]$Repo, [Parameter(Mandatory)][string[]]$Arguments)
    $run = Invoke-Native -Command 'git' -Arguments (@('-C', $Repo) + $Arguments)
    if ($run.ExitCode -ne 0) { throw ("git no repo de fixture falhou: {0}" -f $run.Output.Trim()) }
    return $run.Output.Trim()
}

function New-FixtureRepo {
    param([Parameter(Mandatory)][string]$Root)
    $repo = Join-Path $Root 'repo'
    New-Item -ItemType Directory -Force -Path (Join-Path $repo 'scripts\hooks') | Out-Null
    foreach ($name in $skillsNames) {
        $dest = Join-Path $repo ".agents\skills\$name"
        Copy-Item -LiteralPath (Join-Path $repoRoot ".agents\skills\$name") -Destination $dest -Recurse -Force
        Write-Utf8 -Path (Join-Path $dest 'fixture-marker.txt') -Text "sync-delivery fixture: $name`n"
    }
    $agents = Read-Utf8 -Path (Join-Path $repoRoot 'AGENTS.md')
    Write-Utf8 -Path (Join-Path $repo 'AGENTS.md') -Text ($agents.TrimEnd() + "`n`n<!-- sync-delivery fixture -->`n")
    Copy-Item -LiteralPath (Join-Path $repoRoot '.gitignore') -Destination (Join-Path $repo '.gitignore') -Force
    Copy-Item -LiteralPath $syncScript -Destination (Join-Path $repo 'scripts\sync-delivery.ps1') -Force
    Copy-Item -LiteralPath $hooksInstaller -Destination (Join-Path $repo 'scripts\install-git-hooks.ps1') -Force
    Copy-Item -LiteralPath $hookTemplate -Destination (Join-Path $repo 'scripts\hooks\post-commit') -Force
    $init = Invoke-Native -Command 'git' -Arguments @('-C', $repo, 'init', '-q')
    if ($init.ExitCode -ne 0) { throw ("git init falhou no fixture: {0}" -f $init.Output.Trim()) }
    $null = Invoke-Native -Command 'git' -Arguments @('-C', $repo, 'config', 'user.name', 'workflows test')
    $null = Invoke-Native -Command 'git' -Arguments @('-C', $repo, 'config', 'user.email', 'workflows-test@example.invalid')
    $null = Invoke-Native -Command 'git' -Arguments @('-C', $repo, 'config', 'commit.gpgsign', 'false')
    $add = Invoke-Native -Command 'git' -Arguments @('-C', $repo, 'add', '-A')
    if ($add.ExitCode -ne 0) { throw ("git add falhou no fixture: {0}" -f $add.Output.Trim()) }
    $commit = Invoke-Native -Command 'git' -Arguments @('-C', $repo, 'commit', '-q', '-m', 'fixture inicial')
    if ($commit.ExitCode -ne 0) { throw ("git commit falhou no fixture: {0}" -f $commit.Output.Trim()) }
    return $repo
}

function New-TestEnv {
    param([string]$Name = 'sync')
    $root = New-TempRoot -Name $Name
    return [pscustomobject]@{
        Root   = $root
        Repo   = (New-FixtureRepo -Root $root)
        Dist   = Join-Path $root 'dist\skills'
        Codex  = Join-Path $root 'codex'
        Hermes = Join-Path $root 'hermes-home'
        Backup = Join-Path $root 'backups'
    }
}

function Invoke-Sync {
    param(
        [Parameter(Mandatory)]$TestEnv,
        [string[]]$ExtraArgs = @(),
        [hashtable]$RootOverrides,
        [switch]$WithHermes,
        [switch]$NoSkipAhk,
        [switch]$DryRun
    )
    $roots = @{
        RepoRoot         = $TestEnv.Repo
        DistributionRoot = $TestEnv.Dist
        CodexRoot        = $TestEnv.Codex
        HermesHome       = $TestEnv.Hermes
        BackupRoot       = $TestEnv.Backup
    }
    if ($PSBoundParameters.ContainsKey('RootOverrides')) {
        foreach ($key in @($RootOverrides.Keys)) { $roots[$key] = $RootOverrides[$key] }
    }
    $arguments = @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $syncScript,
        '-RepoRoot', $roots['RepoRoot'],
        '-DistributionRoot', $roots['DistributionRoot'],
        '-CodexRoot', $roots['CodexRoot'],
        '-HermesHome', $roots['HermesHome'],
        '-BackupRoot', $roots['BackupRoot']
    )
    if (-not $WithHermes) { $arguments += '-SkipHermes' }
    if (-not $NoSkipAhk) { $arguments += '-SkipAhk' }
    if ($DryRun) { $arguments += '-DryRun' }
    $arguments += $ExtraArgs
    return Invoke-Native -Command $powerShellExe -Arguments $arguments
}

function Invoke-HooksInstaller {
    param([Parameter(Mandatory)]$TestEnv)
    $hookBackup = Join-Path $TestEnv.Root 'hook-backups'
    $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $hooksInstaller, '-RepoRoot', $TestEnv.Repo, '-BackupRoot', $hookBackup)
    $run = Invoke-Native -Command $powerShellExe -Arguments $arguments
    $run | Add-Member -NotePropertyName HookBackup -NotePropertyValue $hookBackup -Force
    return $run
}

# --- fila do hook: stub de sync com gate e espera deterministica --------------
# O stub registra cada rodada em .local\stub\runs.log, respeita gate/release e
# exit forcado por rodada (round-<n>.gate, round-<n>.release, round-<n>.exit) e
# grava .local\stub\version.json (o HEAD no inicio da rodada, como o sync real)
# a cada rodada de sucesso. 'autopending' simula um produtor que enfileira
# gatilhos durante cada rodada.
$stubSyncScript = @'
param([switch]$SkipAhk)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$stateDir = Join-Path $repo '.local\stub'
New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
$runsLog = Join-Path $stateDir 'runs.log'
$counterFile = Join-Path $stateDir 'round-counter.txt'
$round = 1
if (Test-Path -LiteralPath $counterFile) { $round = [int](Get-Content -LiteralPath $counterFile -Raw) + 1 }
[IO.File]::WriteAllText($counterFile, [string]$round)
$head = (& git -C $repo rev-parse --short HEAD).Trim()
$date = (& git -C $repo log -1 --format=%cs).Trim()
function Add-RunLine {
    param([string]$Line)
    for ($attempt = 0; $attempt -lt 50; $attempt++) {
        try { Add-Content -LiteralPath $runsLog -Value $Line -ErrorAction Stop; return }
        catch { Start-Sleep -Milliseconds 50 }
    }
    throw ("runs.log nao pode ser atualizado: {0}" -f $Line)
}
Add-RunLine -Line ("round {0} start {1} skipahk={2}" -f $round, (Get-Date -Format 'HH:mm:ss.fff'), $SkipAhk.IsPresent)
if (Test-Path -LiteralPath (Join-Path $stateDir 'autopending')) {
    $pending = Join-Path $repo '.local\sync\.pending'
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $pending) | Out-Null
    [IO.File]::WriteAllText($pending, '')
}
if (Test-Path -LiteralPath (Join-Path $stateDir ("round-{0}.gate" -f $round))) {
    $release = Join-Path $stateDir ("round-{0}.release" -f $round)
    $deadline = (Get-Date).AddSeconds(60)
    while (-not (Test-Path -LiteralPath $release)) {
        if ((Get-Date) -gt $deadline) { break }
        Start-Sleep -Milliseconds 100
    }
}
$exitCode = 0
$exitFile = Join-Path $stateDir ("round-{0}.exit" -f $round)
if (Test-Path -LiteralPath $exitFile) { $exitCode = [int](Get-Content -LiteralPath $exitFile -Raw) }
if ($exitCode -eq 0) {
    $version = [pscustomobject]@{ commit = $head; date = $date }
    [IO.File]::WriteAllText((Join-Path $stateDir 'version.json'), ($version | ConvertTo-Json -Compress))
}
Add-RunLine -Line ("round {0} end exit={1}" -f $round, $exitCode)
exit $exitCode
'@

function Set-StubSync {
    param([Parameter(Mandatory)]$TestEnv)
    Write-Utf8 -Path (Join-Path $TestEnv.Repo 'scripts\sync-delivery.ps1') -Text $stubSyncScript
    New-Item -ItemType Directory -Force -Path (Join-Path $TestEnv.Repo '.local\stub') | Out-Null
}

function New-StubStateFile {
    param([Parameter(Mandatory)]$TestEnv, [Parameter(Mandatory)][string]$Name, [string]$Text = '')
    $path = Join-Path $TestEnv.Repo (".local\stub\{0}" -f $Name)
    $parent = Split-Path -Parent $path
    if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    [IO.File]::WriteAllText($path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-HookSyncDir {
    param([Parameter(Mandatory)]$TestEnv)
    return (Join-Path $TestEnv.Repo '.local\sync')
}

function Get-StubRuns {
    param([Parameter(Mandatory)]$TestEnv)
    $path = Join-Path $TestEnv.Repo '.local\stub\runs.log'
    if (-not (Test-Path -LiteralPath $path)) { return @() }
    # Compartilhamento ReadWrite: o monitoramento nao pode travar as gravacoes do stub.
    $text = $null
    try {
        $stream = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
        try {
            $reader = New-Object System.IO.StreamReader($stream)
            try { $text = $reader.ReadToEnd() } finally { $reader.Dispose() }
        } finally { $stream.Dispose() }
    } catch {
        return @()
    }
    if ($null -eq $text) { return @() }
    return @($text -split "`r?`n" | Where-Object { $_.Trim() })
}

function Get-HookInvocationLogs {
    param([Parameter(Mandatory)]$TestEnv)
    $dir = Get-HookSyncDir -TestEnv $TestEnv
    if (-not (Test-Path -LiteralPath $dir)) { return @() }
    return @(Get-ChildItem -LiteralPath $dir -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^[0-9]{8}-[0-9]{6}-[0-9]+\.log$' } |
        Sort-Object Name)
}

function Get-StubCounter {
    param([Parameter(Mandatory)]$TestEnv, [Parameter(Mandatory)][string]$Pattern)
    return @(Get-StubRuns -TestEnv $TestEnv | Where-Object { $_ -match $Pattern }).Count
}

function Get-DeferredCount {
    param([Parameter(Mandatory)]$TestEnv)
    $path = Join-Path (Get-HookSyncDir -TestEnv $TestEnv) 'skipped.log'
    if (-not (Test-Path -LiteralPath $path)) { return 0 }
    return @(Get-Content -LiteralPath $path -ErrorAction SilentlyContinue | Where-Object { $_.Trim() }).Count
}

function Invoke-FixtureCommit {
    param([Parameter(Mandatory)]$TestEnv, [Parameter(Mandatory)][string]$Message)
    Add-Content -LiteralPath (Join-Path $TestEnv.Repo 'hook-commits.txt') -Value $Message
    $add = Invoke-Native -Command 'git' -Arguments @('-C', $TestEnv.Repo, 'add', '-A')
    if ($add.ExitCode -ne 0) { throw ("git add falhou: {0}" -f $add.Output.Trim()) }
    return Invoke-Native -Command 'git' -Arguments @('-C', $TestEnv.Repo, 'commit', '-q', '-m', $Message)
}

function Read-StubVersion {
    param([Parameter(Mandatory)]$TestEnv)
    $path = Join-Path $TestEnv.Repo '.local\stub\version.json'
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    return (Read-Utf8 -Path $path | ConvertFrom-Json)
}

function Wait-Until {
    param([Parameter(Mandatory)][scriptblock]$Condition, [int]$TimeoutSeconds = 45)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if (& $Condition) { return $true }
        Start-Sleep -Milliseconds 100
    }
    return $false
}

function Get-HermesCliPath {
    $command = Get-Command -Name hermes -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $command) { return $null }
    if ($command.Path) { return $command.Path }
    return $command.Source
}

function Invoke-HermesCliValue {
    param([Parameter(Mandatory)][string]$HomeDir, [Parameter(Mandatory)][string]$Key, [Parameter(Mandatory)][string]$Exe)
    $previous = $env:HERMES_HOME
    $env:HERMES_HOME = $HomeDir
    try {
        $run = Invoke-Native -Command $Exe -Arguments @('config', 'get', $Key)
    } finally {
        if ($null -ne $previous) { $env:HERMES_HOME = $previous } else { Remove-Item Env:HERMES_HOME -ErrorAction SilentlyContinue }
    }
    return [pscustomobject]@{ Output = ($run.Output -replace "`r`n", "`n").Trim(); ExitCode = $run.ExitCode }
}

# Leitura estruturada oficial (`--json`) com a mesma decodificacao UTF-8 do script,
# para conferir o VALOR (nao o texto do dump YAML) das listas regravadas.
function Invoke-HermesCliJson {
    param([Parameter(Mandatory)][string]$HomeDir, [Parameter(Mandatory)][string]$Key, [Parameter(Mandatory)][string]$Exe)
    $previous = $env:HERMES_HOME
    $previousEncoding = $null
    $env:HERMES_HOME = $HomeDir
    try {
        try {
            $previousEncoding = [Console]::OutputEncoding
            [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        } catch {
            $previousEncoding = $null
        }
        $run = Invoke-Native -Command $Exe -Arguments @('config', 'get', $Key, '--json')
    } finally {
        if ($null -ne $previousEncoding) {
            try { [Console]::OutputEncoding = $previousEncoding } catch { }
        }
        if ($null -ne $previous) { $env:HERMES_HOME = $previous } else { Remove-Item Env:HERMES_HOME -ErrorAction SilentlyContinue }
    }
    $text = (($run.Output -replace "`r`n", "`n").Trim())
    $value = $null
    try { $value = ($text | ConvertFrom-Json) } catch { $value = $null }
    return [pscustomobject]@{ Output = $text; Value = $value; ExitCode = $run.ExitCode }
}

function Get-ShExe {
    foreach ($name in @('sh.exe', 'bash.exe', 'sh', 'bash')) {
        $command = Get-Command -Name $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command) {
            if ($command.Path) { return $command.Path }
            return $command.Source
        }
    }
    $git = Get-Command -Name git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($git) {
        $gitDir = Split-Path -Parent (Split-Path -Parent $git.Source)
        foreach ($rel in @('usr\bin\sh.exe', 'bin\sh.exe', 'usr\bin\bash.exe')) {
            $candidate = Join-Path $gitDir $rel
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
        }
    }
    return $null
}

function Set-FakeAhkReload {
    param([Parameter(Mandatory)][string]$Repo, [Parameter(Mandatory)][string]$Stub)
    $ahkDir = Join-Path $Repo 'ahk'
    New-Item -ItemType Directory -Force -Path $ahkDir | Out-Null
    Write-Utf8 -Path (Join-Path $ahkDir 'reload-prompt-pad.ps1') -Text $Stub
    $add = Invoke-Native -Command 'git' -Arguments @('-C', $Repo, 'add', '-A')
    if ($add.ExitCode -ne 0) { throw ("git add (stub ahk) falhou: {0}" -f $add.Output.Trim()) }
    $commit = Invoke-Native -Command 'git' -Arguments @('-C', $Repo, 'commit', '-q', '-m', 'stub do reload do pad')
    if ($commit.ExitCode -ne 0) { throw ("git commit (stub ahk) falhou: {0}" -f $commit.Output.Trim()) }
}

# Suja uma skill da distribuicao para garantir que a execucao tenha mudanca aplicada.
function Set-StaleWorkflows {
    param([Parameter(Mandatory)]$TestEnv)
    Write-Utf8 -Path (Join-Path $TestEnv.Dist 'workflows\stale-run.txt') -Text ("{0}`n" -f (Get-Date).Ticks)
}

function Get-RealSyncSnapshot {
    param([Parameter(Mandatory)][string]$Dir)
    if (-not (Test-Path -LiteralPath $Dir)) { return @() }
    return @(Get-ChildItem -LiteralPath $Dir -Recurse -File -Force -ErrorAction SilentlyContinue |
        Sort-Object FullName |
        ForEach-Object { "{0}|{1}|{2}" -f $_.FullName, $_.Length, $_.LastWriteTimeUtc.Ticks })
}

# O hook de verdade desta maquina grava logs em <repoReal>\.local\sync; a suite nao pode
# criar nem alterar nada ali (a linha do tempo e comparada no bloco de escopo). O @() nos
# call sites e obrigatorio: em PS 5.1 funcao que devolve lista vazia vira $null e o
# Compare-Object do bloco de escopo lancaria erro de binding em maquina sem o diretorio.
$realSyncDir    = Join-Path $repoRoot '.local\sync'
$realSyncBefore = @(Get-RealSyncSnapshot -Dir $realSyncDir)

# ---------------------------------------------------------------------------

Write-Host '== preflight: sobreposicao de raizes falha antes de escrever =='

$envPreflight = New-TestEnv -Name 'sync-preflight'
$insideBackup = Join-Path $envPreflight.Repo 'backups-inside'
$runPreflight = Invoke-Sync -TestEnv $envPreflight -RootOverrides @{ BackupRoot = $insideBackup }
Assert-True ($runPreflight.ExitCode -ne 0) 'preflight: exit code diferente de 0'
Assert-TextContains $runPreflight.Output 'BackupRoot nao pode ser igual a nem estar dentro de' 'preflight: mensagem clara na sobreposicao'
Assert-True (-not (Test-Path -LiteralPath $envPreflight.Dist)) 'preflight: nenhuma distribuicao criada'
Assert-True (-not (Test-Path -LiteralPath $envPreflight.Codex)) 'preflight: nenhum AGENTS.md do Codex criado'
Assert-True (-not (Test-Path -LiteralPath $insideBackup)) 'preflight: nenhum diretorio de backup criado'

Write-Host '== primeira execucao: skills novas, version.json e bloco do Codex criado =='

$envFirst = New-TestEnv -Name 'sync-first'
$runFirst = Invoke-Sync -TestEnv $envFirst
Assert-Equal 0 $runFirst.ExitCode ("primeira execucao: exit code 0 ({0})" -f ($runFirst.Output.Trim() -split "`n")[-1])
Assert-TextContains $runFirst.Output 'Distribuicao sincronizada' 'primeira execucao: sucesso declarado'
Assert-TextContains $runFirst.Output 'ahk: recarga nao tentada (-SkipAhk)' 'primeira execucao: alvo AHK pulado e declarado'
Assert-True (-not (Test-Path -LiteralPath $envFirst.Backup)) 'primeira execucao: nenhum backup (nada existia para preservar)'

$fixtureHead = Get-FixtureValue -Repo $envFirst.Repo -Arguments @('rev-parse', '--short', 'HEAD')
$fixtureDate = (Get-FixtureValue -Repo $envFirst.Repo -Arguments @('log', '-1', '--format=%cs')).Trim()

foreach ($name in $skillsNames) {
    Assert-True (Test-Path -LiteralPath (Join-Path $envFirst.Dist "$name\SKILL.md") -PathType Leaf) "primeira execucao: skill $name copiada"
    Assert-True (Test-TreeShaMapEqual (Get-TreeShaMap -Path (Join-Path $envFirst.Repo ".agents\skills\$name")) (Get-TreeShaMap -Path (Join-Path $envFirst.Dist $name))) "primeira execucao: skill $name identica ao repo de fixture"
}
Assert-True (Test-Path -LiteralPath (Join-Path $envFirst.Dist 'workflows\fixture-marker.txt') -PathType Leaf) 'primeira execucao: conteudo veio do repo de fixture (-RepoRoot respeitado)'

$versionPath = Join-Path $envFirst.Dist 'version.json'
Assert-FileExists -Path $versionPath -Message 'primeira execucao: version.json gravado'
$version = Read-Utf8 -Path $versionPath | ConvertFrom-Json
Assert-Equal $fixtureHead $version.commit 'version.json: commit = git rev-parse --short HEAD do repo'
Assert-Equal $fixtureDate $version.date 'version.json: date = data do commit'
foreach ($name in $skillsNames) {
    $expected = Get-TreeShaTest -Path (Join-Path $envFirst.Repo ".agents\skills\$name")
    Assert-Equal $expected $version.skills.PSObject.Properties[$name].Value "version.json: sha256 do conteudo de $name confere"
}
Assert-Equal $envFirst.Dist $version.targets.skills.root 'version.json: raiz da distribuicao registrada'
Assert-Equal (Join-Path $envFirst.Codex 'AGENTS.md') $version.targets.codex.agents 'version.json: AGENTS.md do Codex registrado'
Assert-Equal $envFirst.Hermes $version.targets.hermes.home 'version.json: home do Hermes registrado'
Assert-Equal (Join-Path $envFirst.Repo 'ahk\reload-prompt-pad.ps1') $version.targets.ahk.reload 'version.json: caminho do reload do Prompt Pad registrado'

$codexPath = Join-Path $envFirst.Codex 'AGENTS.md'
Assert-FileExists -Path $codexPath -Message 'primeira execucao: AGENTS.md do Codex criado'
$codexText = Read-Utf8 -Path $codexPath
Assert-TextContains $codexText '<!-- WORKFLOWS_START -->' 'bloco do Codex: marcador inicial'
Assert-TextContains $codexText '<!-- WORKFLOWS_END -->' 'bloco do Codex: marcador final'
Assert-TextContains $codexText ("<!-- workflows version: {0} {1} -->" -f $fixtureHead, $fixtureDate) 'bloco do Codex: linha de versao atual'
Assert-TextContains $codexText 'sync-delivery fixture' 'bloco do Codex: regras vieram do AGENTS.md do repo'

Write-Host '== backup por origem: bytes originais verificados e copias antigas substituidas =='

$envBackup = New-TestEnv -Name 'sync-backup'
$oldHashes = @{}
foreach ($name in $skillsNames) {
    $dest = Join-Path $envBackup.Dist $name
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    Write-Utf8 -Path (Join-Path $dest 'SKILL.md') -Text "# $name versao antiga`n"
    $oldHashes[$name] = Get-Sha -Path (Join-Path $dest 'SKILL.md')
}
Write-Utf8 -Path (Join-Path $envBackup.Dist 'workflows\stale.txt') -Text "arquivo que nao existe mais no repositorio`n"
$personalDir = Join-Path $envBackup.Dist 'minha-skill'
New-Item -ItemType Directory -Force -Path $personalDir | Out-Null
Write-Utf8 -Path (Join-Path $personalDir 'SKILL.md') -Text "# minha skill pessoal`n"
Write-Utf8 -Path (Join-Path $envBackup.Dist 'notas.md') -Text "notas pessoais`n"
$personalSha = Get-Sha -Path (Join-Path $personalDir 'SKILL.md')
$notasSha = Get-Sha -Path (Join-Path $envBackup.Dist 'notas.md')

$runBackup = Invoke-Sync -TestEnv $envBackup
Assert-Equal 0 $runBackup.ExitCode ("backup: execucao ok ({0})" -f ($runBackup.Output.Trim() -split "`n")[-1])
Assert-TextContains $runBackup.Output 'Backup:' 'backup: diretorio de backup informado'
$backupDirs = @(Get-ChildItem -LiteralPath $envBackup.Backup -Directory -ErrorAction SilentlyContinue)
Assert-Equal 1 $backupDirs.Count 'backup: exatamente um diretorio de backup'
if ($backupDirs.Count -eq 1) {
    $backupDir = $backupDirs[0].FullName
    foreach ($name in $skillsNames) {
        $backupFile = Join-Path $backupDir "skills\$name\SKILL.md"
        Assert-FileExists -Path $backupFile -Message "backup: skill $name na origem skills"
        Assert-Equal $oldHashes[$name] (Get-Sha -Path $backupFile) "backup: bytes originais de $name verificados"
    }
    Assert-FileExists -Path (Join-Path $backupDir 'skills\workflows\stale.txt') 'backup: arquivo obsoleto tambem preservado'
}
foreach ($name in $skillsNames) {
    Assert-True (Test-TreeShaMapEqual (Get-TreeShaMap -Path (Join-Path $envBackup.Repo ".agents\skills\$name")) (Get-TreeShaMap -Path (Join-Path $envBackup.Dist $name))) "backup: copia antiga de $name substituida pela do repo"
}
Assert-True (-not (Test-Path -LiteralPath (Join-Path $envBackup.Dist 'workflows\stale.txt'))) 'backup: arquivo obsoleto removido da distribuicao'
Assert-Equal $personalSha (Get-Sha -Path (Join-Path $personalDir 'SKILL.md')) 'preservacao: skill pessoal nao gerenciada intacta'
Assert-Equal $notasSha (Get-Sha -Path (Join-Path $envBackup.Dist 'notas.md')) 'preservacao: arquivo pessoal na raiz da distribuicao intacto'

Write-Host '== codex: bloco atualizado preservando o texto pessoal byte a byte =='

$envCodex = New-TestEnv -Name 'sync-codex'
New-Item -ItemType Directory -Force -Path $envCodex.Codex | Out-Null
$personalBefore = "# Regras pessoais`n`n- nao tocar nesta parte`n`n"
$personalAfter = "`n## Secao pessoal final`n- tambem intocada`n"
$oldBlock = "<!-- WORKFLOWS_START -->`n<!-- workflows version: deadbee 2000-01-01 -->`nconteudo antigo do bloco`n<!-- WORKFLOWS_END -->"
Write-Utf8 -Path (Join-Path $envCodex.Codex 'AGENTS.md') -Text ($personalBefore + $oldBlock + $personalAfter)

$runCodex = Invoke-Sync -TestEnv $envCodex
Assert-Equal 0 $runCodex.ExitCode 'codex: execucao ok'
$codexUpdated = Read-Utf8 -Path (Join-Path $envCodex.Codex 'AGENTS.md')
$codexHead = Get-FixtureValue -Repo $envCodex.Repo -Arguments @('rev-parse', '--short', 'HEAD')
$codexDate = (Get-FixtureValue -Repo $envCodex.Repo -Arguments @('log', '-1', '--format=%cs')).Trim()
Assert-TextContains $codexUpdated ("<!-- workflows version: {0} {1} -->" -f $codexHead, $codexDate) 'codex: bloco na versao atual'
Assert-True (-not $codexUpdated.Contains('deadbee')) 'codex: versao antiga removida do bloco'
Assert-True (-not $codexUpdated.Contains('conteudo antigo do bloco')) 'codex: conteudo antigo do bloco removido'
Assert-True $codexUpdated.StartsWith($personalBefore) 'codex: texto pessoal antes do bloco intacto'
Assert-True $codexUpdated.EndsWith($personalAfter) 'codex: texto pessoal depois do bloco intacto'
Assert-TextContains $codexUpdated 'sync-delivery fixture' 'codex: bloco carrega as regras do repo de fixture'

Write-Host '== idempotencia: segunda execucao Nada a fazer, sem backup novo, hashes iguais =='

$envIdem = New-TestEnv -Name 'sync-idem'
$staleDest = Join-Path $envIdem.Dist 'workflows'
New-Item -ItemType Directory -Force -Path $staleDest | Out-Null
Write-Utf8 -Path (Join-Path $staleDest 'SKILL.md') -Text "# versao antiga`n"
$runIdem1 = Invoke-Sync -TestEnv $envIdem
Assert-Equal 0 $runIdem1.ExitCode 'idempotencia: primeira execucao ok'
Assert-Equal 1 @(Get-ChildItem -LiteralPath $envIdem.Backup -Directory -ErrorAction SilentlyContinue).Count 'idempotencia: primeira execucao cria o backup das copias antigas'
$distBefore = Get-TreeShaMap -Path $envIdem.Dist
$codexBefore = Get-Sha -Path (Join-Path $envIdem.Codex 'AGENTS.md')
$backupsBefore = @(Get-ChildItem -LiteralPath $envIdem.Backup -Directory -ErrorAction SilentlyContinue).Count

$runIdem2 = Invoke-Sync -TestEnv $envIdem
Assert-Equal 0 $runIdem2.ExitCode 'idempotencia: segunda execucao exit 0'
Assert-TextContains $runIdem2.Output 'Nada a fazer; distribuicao ja sincronizada' 'idempotencia: segunda execucao declara Nada a fazer'
Assert-True (Test-TreeShaMapEqual $distBefore (Get-TreeShaMap -Path $envIdem.Dist)) 'idempotencia: distribuicao byte-identica'
Assert-Equal $codexBefore (Get-Sha -Path (Join-Path $envIdem.Codex 'AGENTS.md')) 'idempotencia: AGENTS.md do Codex byte-identico'
Assert-Equal $backupsBefore @(Get-ChildItem -LiteralPath $envIdem.Backup -Directory -ErrorAction SilentlyContinue).Count 'idempotencia: nenhum backup novo'
Assert-Equal $distBefore['\version.json'] (Get-Sha -Path (Join-Path $envIdem.Dist 'version.json')) 'idempotencia: version.json byte-identico'

Write-Host '== -DryRun: plano impresso, nenhuma escrita =='

$envDry = New-TestEnv -Name 'sync-dry'
$treeBefore = Get-TreeShaMap -Path $envDry.Root
$runDry = Invoke-Sync -TestEnv $envDry -DryRun
Assert-Equal 0 $runDry.ExitCode ("dryrun: exit code 0 ({0})" -f ($runDry.Output.Trim() -split "`n")[-1])
Assert-TextContains $runDry.Output '[DryRun]' 'dryrun: plano marcado'
Assert-TextContains $runDry.Output 'skills: substituiria' 'dryrun: plano das skills'
Assert-TextContains $runDry.Output 'codex: escreveria' 'dryrun: plano do bloco do Codex'
Assert-TextContains $runDry.Output 'version.json: escreveria' 'dryrun: plano do version.json'
Assert-True (-not (Test-Path -LiteralPath $envDry.Dist)) 'dryrun: nenhuma distribuicao criada'
Assert-True (-not (Test-Path -LiteralPath $envDry.Codex)) 'dryrun: nenhum Codex criado'
Assert-True (-not (Test-Path -LiteralPath $envDry.Backup)) 'dryrun: nenhum backup criado'
Assert-True (Test-TreeShaMapEqual $treeBefore (Get-TreeShaMap -Path $envDry.Root)) 'dryrun: arvore temporaria intacta (nenhuma escrita)'

$null = Invoke-Sync -TestEnv $envDry
$runDry2 = Invoke-Sync -TestEnv $envDry -DryRun
Assert-Equal 0 $runDry2.ExitCode 'dryrun: exit 0 quando ja sincronizado'
Assert-TextContains $runDry2.Output 'Nada a fazer; distribuicao ja sincronizada' 'dryrun: Nada a fazer quando ja sincronizado'
Assert-True (-not $runDry2.Output.Contains('[DryRun] skills: substituiria')) 'dryrun: sem plano falso depois de sincronizado'

Write-Host '== falha de um alvo: outros alvos aplicados, exit != 0 e pendencia nomeada =='

$envFail = New-TestEnv -Name 'sync-fail'
New-Item -ItemType Directory -Force -Path $envFail.Codex | Out-Null
$brokenAgents = "<!-- WORKFLOWS_START -->`nconteudo`n<!-- WORKFLOWS_END -->`n<!-- WORKFLOWS_START -->`nconteudo`n<!-- WORKFLOWS_END -->`n"
Write-Utf8 -Path (Join-Path $envFail.Codex 'AGENTS.md') -Text $brokenAgents
$brokenSha = Get-Sha -Path (Join-Path $envFail.Codex 'AGENTS.md')
$runFail = Invoke-Sync -TestEnv $envFail
Assert-True ($runFail.ExitCode -ne 0) 'falha do codex: exit code diferente de 0'
Assert-TextContains $runFail.Output 'Pendente (nao aplicado):' 'falha do codex: resumo do pendente'
Assert-TextContains $runFail.Output 'codex:' 'falha do codex: pendencia nomeada por alvo'
Assert-TextContains $runFail.Output 'duplicado ou ambiguo' 'falha do codex: causa relatada'
Assert-Equal $brokenSha (Get-Sha -Path (Join-Path $envFail.Codex 'AGENTS.md')) 'falha do codex: arquivo preservado sem escrita'
foreach ($name in $skillsNames) {
    Assert-True (Test-TreeShaMapEqual (Get-TreeShaMap -Path (Join-Path $envFail.Repo ".agents\skills\$name")) (Get-TreeShaMap -Path (Join-Path $envFail.Dist $name))) "falha do codex: skill $name ainda assim aplicada"
}
Assert-FileExists -Path (Join-Path $envFail.Dist 'version.json') -Message 'falha do codex: version.json gravado (skills aplicadas)'

Write-Host '== hermes: skills.external_dirs garantido pelo mecanismo oficial =='

$hermesExe = Get-HermesCliPath
if (-not $hermesExe) {
    Write-Host '  SKIP  CLI `hermes` nao encontrada no PATH; alvo Hermes nao exercitado'
} else {
    $envHermes = New-TestEnv -Name 'sync-hermes'
    New-Item -ItemType Directory -Force -Path $envHermes.Hermes | Out-Null
    Copy-Item -LiteralPath $hermesFixture -Destination (Join-Path $envHermes.Hermes 'config.yaml') -Force
    $hermesConfig = Join-Path $envHermes.Hermes 'config.yaml'
    $hermesOriginalSha = Get-Sha -Path $hermesConfig

    $runHermes = Invoke-Sync -TestEnv $envHermes -WithHermes
    Assert-Equal 0 $runHermes.ExitCode ("hermes: execucao ok ({0})" -f ($runHermes.Output.Trim() -split "`n")[-1])
    Assert-TextContains $runHermes.Output 'hermes: skills.external_dirs +=' 'hermes: mudanca aplicada e relatada'
    Assert-TextContains $runHermes.Output 'conversa nova' 'hermes: aviso de conversa nova'

    $external = Invoke-HermesCliValue -HomeDir $envHermes.Hermes -Key 'skills.external_dirs' -Exe $hermesExe
    Assert-Equal 0 $external.ExitCode 'hermes: skills.external_dirs presente'
    Assert-TextContains $external.Output 'D:\shared\skills' 'hermes: entrada existente preservada'
    Assert-TextContains $external.Output $envHermes.Dist 'hermes: distribuicao adicionada'

    $configText = Read-Utf8 -Path $hermesConfig
    Assert-TextContains $configText 'creation_nudge_interval: 15' 'hermes: chave nao relacionada intacta'
    Assert-TextContains $configText 'mcp-server-time' 'hermes: servidor MCP pessoal intacto'

    $hermesBackups = @(Get-ChildItem -LiteralPath $envHermes.Backup -Directory -ErrorAction SilentlyContinue)
    Assert-Equal 1 $hermesBackups.Count 'hermes: um diretorio de backup'
    if ($hermesBackups.Count -eq 1) {
        $hermesBackupFile = Join-Path $hermesBackups[0].FullName 'hermes\config.yaml'
        Assert-FileExists -Path $hermesBackupFile -Message 'hermes: backup na origem hermes'
        Assert-Equal $hermesOriginalSha (Get-Sha -Path $hermesBackupFile) 'hermes: bytes originais do config.yaml verificados'
    }

    $runHermes2 = Invoke-Sync -TestEnv $envHermes -WithHermes
    Assert-Equal 0 $runHermes2.ExitCode 'hermes: segunda execucao exit 0'
    Assert-TextContains $runHermes2.Output 'Nada a fazer; distribuicao ja sincronizada' 'hermes: idempotente na segunda execucao'
    Assert-Equal 1 @(Get-ChildItem -LiteralPath $envHermes.Backup -Directory -ErrorAction SilentlyContinue).Count 'hermes: nenhum backup novo'
}

Write-Host '== hermes: entrada existente com ACENTO e ESPACO sobrevive sem corrupcao =='

if ($hermesExe) {
    # Os fontes PS do repo sao ASCII: a entrada esperada vem da propria fixture,
    # entao nenhum acento precisa ser transcrito a mao aqui.
    $accentFixture = Join-Path $repoRoot 'tests\fixtures\hermes\config-accented.yaml'
    $entradaAcentuada = [regex]::Match((Read-Utf8 -Path $accentFixture), "external_dirs:\s*\[\s*'([^']+)'").Groups[1].Value
    Assert-True ($entradaAcentuada.Contains([string][char]0xE7)) 'hermes acento: fixture carregada com a entrada acentuada'

    $envAccent = New-TestEnv -Name 'sync-hermes-accent'
    New-Item -ItemType Directory -Force -Path $envAccent.Hermes | Out-Null
    Copy-Item -LiteralPath $accentFixture -Destination (Join-Path $envAccent.Hermes 'config.yaml') -Force

    $runAccent = Invoke-Sync -TestEnv $envAccent -WithHermes
    Assert-Equal 0 $runAccent.ExitCode ("hermes acento: execucao ok ({0})" -f ($runAccent.Output.Trim() -split "`n")[-1])
    Assert-TextContains $runAccent.Output 'hermes: skills.external_dirs +=' 'hermes acento: mudanca aplicada e relatada'

    $jsonAccent = Invoke-HermesCliJson -HomeDir $envAccent.Hermes -Key 'skills.external_dirs' -Exe $hermesExe
    Assert-Equal 0 $jsonAccent.ExitCode 'hermes acento: leitura JSON ok'
    $valoresAccent = @($jsonAccent.Value)
    Assert-True ($valoresAccent -contains $entradaAcentuada) 'hermes acento: entrada existente intacta (acento byte a byte)'
    Assert-True ($valoresAccent -contains 'D:\shared\skills') 'hermes acento: segunda entrada existente intacta'
    Assert-True ($valoresAccent -contains $envAccent.Dist) 'hermes acento: distribuicao adicionada'
    Assert-Equal 0 @($valoresAccent | Where-Object { $_ -match '\\x' }).Count 'hermes acento: nenhum escape hexadecimal literal no valor'

    $configAccent = Read-Utf8 -Path (Join-Path $envAccent.Hermes 'config.yaml')
    Assert-True ($configAccent.Contains($entradaAcentuada)) 'hermes acento: config.yaml mantem o caminho acentuado'
    Assert-True (-not $configAccent.Contains('\\skills')) 'hermes acento: nenhuma barra dobrada no config.yaml'
    Assert-True (-not $configAccent.Contains('\x')) 'hermes acento: nenhum escape hexadecimal no config.yaml'
}

Write-Host '== hermes: HERMES_HOME com acento nao derruba o alvo (hermes config path) =='

if ($hermesExe) {
    $cedilhaTil = [string]([char]0xE7) + [char]0xE3
    $envAcentoHome = New-TestEnv -Name 'sync-hermes-home'
    $homeAcentuado = Join-Path $envAcentoHome.Root ('hermes ' + $cedilhaTil)
    New-Item -ItemType Directory -Force -Path $homeAcentuado | Out-Null
    Copy-Item -LiteralPath $hermesFixture -Destination (Join-Path $homeAcentuado 'config.yaml') -Force

    $runHome = Invoke-Sync -TestEnv $envAcentoHome -WithHermes -RootOverrides @{ HermesHome = $homeAcentuado }
    Assert-Equal 0 $runHome.ExitCode ("hermes home acentuado: alvo aplicado ({0})" -f ($runHome.Output.Trim() -split "`n")[-1])
    Assert-TextContains $runHome.Output 'hermes: skills.external_dirs +=' 'hermes home acentuado: mudanca aplicada e relatada'

    $jsonHome = Invoke-HermesCliJson -HomeDir $homeAcentuado -Key 'skills.external_dirs' -Exe $hermesExe
    Assert-Equal 0 $jsonHome.ExitCode 'hermes home acentuado: leitura JSON ok'
    Assert-True (@($jsonHome.Value) -contains $envAcentoHome.Dist) 'hermes home acentuado: distribuicao na lista'
}

Write-Host '== hermes: CLI ausente vira pendencia do alvo, sem impedir os outros =='

$envNoCli = New-TestEnv -Name 'sync-hermes-nocli'
New-Item -ItemType Directory -Force -Path $envNoCli.Hermes | Out-Null
Copy-Item -LiteralPath $hermesFixture -Destination (Join-Path $envNoCli.Hermes 'config.yaml') -Force
$gitDir = Split-Path -Parent (Get-Command -Name git -CommandType Application | Select-Object -First 1).Source
$previousPath = $env:PATH
$env:PATH = ("{0};{1}\System32;{1}" -f $gitDir, $env:SystemRoot)
try {
    $runNoCli = Invoke-Sync -TestEnv $envNoCli -WithHermes
} finally {
    $env:PATH = $previousPath
}
Assert-True ($runNoCli.ExitCode -ne 0) 'hermes sem CLI: exit code diferente de 0'
Assert-TextContains $runNoCli.Output 'Executavel do Hermes nao encontrado no PATH' 'hermes sem CLI: causa relatada'
Assert-TextContains $runNoCli.Output '-SkipHermes' 'hermes sem CLI: orienta o -SkipHermes'
foreach ($name in $skillsNames) {
    Assert-True (Test-TreeShaMapEqual (Get-TreeShaMap -Path (Join-Path $envNoCli.Repo ".agents\skills\$name")) (Get-TreeShaMap -Path (Join-Path $envNoCli.Dist $name))) "hermes sem CLI: skill $name ainda assim aplicada"
}
Assert-FileExists -Path (Join-Path $envNoCli.Dist 'version.json') -Message 'hermes sem CLI: version.json gravado'

Write-Host '== -SkipCodex: bloco nao tocado e skills aplicadas =='

$envSkip = New-TestEnv -Name 'sync-skipcodex'
$runSkip = Invoke-Sync -TestEnv $envSkip -ExtraArgs @('-SkipCodex')
Assert-Equal 0 $runSkip.ExitCode 'skipcodex: exit 0'
Assert-TextContains $runSkip.Output 'codex: bloco gerenciado nao tocado (-SkipCodex)' 'skipcodex: alvo declarado como pulado'
Assert-True (-not (Test-Path -LiteralPath $envSkip.Codex)) 'skipcodex: nenhum Codex criado'
Assert-FileExists -Path (Join-Path $envSkip.Dist 'version.json') -Message 'skipcodex: version.json gravado'

Write-Host '== ahk: alvo exercitado com script de recarga de fixture (nunca o pad real) =='

$ahkStub = @'
param([switch]$ListOnly)
$state = $env:FAKE_PAD_STATE
if ($ListOnly) {
    if ($state -eq 'running') {
        Write-Host 'EXE;C:\fake\AutoHotkey64.exe'
        Write-Host 'INSTANCE;PID=4242;KIND=AUTHORIZED;SCRIPT=C:\fake\pad.ahk'
    } elseif ($state -eq 'error') {
        Write-Host 'AutoHotkey v2 nao encontrado. Instale o AutoHotkey v2 e rode de novo.'
        exit 1
    }
    exit 0
}
if ($env:FAKE_PAD_MARKER) { Add-Content -LiteralPath $env:FAKE_PAD_MARKER -Value 'reload' }
exit 0
'@

$envAhk = New-TestEnv -Name 'sync-ahk'
Set-FakeAhkReload -Repo $envAhk.Repo -Stub $ahkStub
$ahkMarker = Join-Path $envAhk.Root 'ahk-reload-marker.txt'
$previousPadState = $env:FAKE_PAD_STATE
$previousPadMarker = $env:FAKE_PAD_MARKER
try {
    $env:FAKE_PAD_STATE = 'stopped'
    $env:FAKE_PAD_MARKER = $ahkMarker
    Set-StaleWorkflows -TestEnv $envAhk
    $runAhkStopped = Invoke-Sync -TestEnv $envAhk -NoSkipAhk
    Assert-Equal 0 $runAhkStopped.ExitCode 'ahk parado: exit 0'
    Assert-TextContains $runAhkStopped.Output 'Prompt Pad nao esta rodando; recarga pulada' 'ahk parado: pula e reporta'
    Assert-True (-not (Test-Path -LiteralPath $ahkMarker)) 'ahk parado: nenhuma recarga executada'

    $env:FAKE_PAD_STATE = 'running'
    Set-StaleWorkflows -TestEnv $envAhk
    $runAhkRunning = Invoke-Sync -TestEnv $envAhk -NoSkipAhk
    Assert-Equal 0 $runAhkRunning.ExitCode 'ahk rodando: exit 0'
    Assert-TextContains $runAhkRunning.Output 'ahk: Prompt Pad recarregado' 'ahk rodando: recarga relatada'
    Assert-FileExists -Path $ahkMarker -Message 'ahk rodando: script de recarga invocado'
    if (Test-Path -LiteralPath $ahkMarker) {
        Assert-Equal 1 @(Get-Content -LiteralPath $ahkMarker -ErrorAction SilentlyContinue).Count 'ahk rodando: recarga executada uma unica vez'
    }

    $env:FAKE_PAD_STATE = 'error'
    Set-StaleWorkflows -TestEnv $envAhk
    $runAhkError = Invoke-Sync -TestEnv $envAhk -NoSkipAhk
    Assert-Equal 0 $runAhkError.ExitCode 'ahk indisponivel: exit 0 (estado indeterminado nao falha o sync)'
    Assert-TextContains $runAhkError.Output 'ahk: recarga pulada' 'ahk indisponivel: pula com nota'
    Assert-Equal 1 @(Get-Content -LiteralPath $ahkMarker -ErrorAction SilentlyContinue).Count 'ahk indisponivel: nenhuma recarga nova'
} finally {
    if ($null -ne $previousPadState) { $env:FAKE_PAD_STATE = $previousPadState } else { Remove-Item Env:FAKE_PAD_STATE -ErrorAction SilentlyContinue }
    if ($null -ne $previousPadMarker) { $env:FAKE_PAD_MARKER = $previousPadMarker } else { Remove-Item Env:FAKE_PAD_MARKER -ErrorAction SilentlyContinue }
}

Write-Host '== hook: instalacao idempotente, backup de hook alheio, sintaxe sh =='

$envHook = New-TestEnv -Name 'sync-hook'
$hookPath = Join-Path $envHook.Repo '.git\hooks\post-commit'
$foreignHook = "#!/bin/sh`necho hook alheio`n"
Write-Utf8 -Path $hookPath -Text $foreignHook
$foreignSha = Get-Sha -Path $hookPath

$runHook1 = Invoke-HooksInstaller -TestEnv $envHook
Assert-Equal 0 $runHook1.ExitCode ("hook: instalador exit 0 ({0})" -f ($runHook1.Output.Trim() -split "`n")[-1])
Assert-FileExists -Path $hookPath -Message 'hook: post-commit instalado'
$templateText = (Read-Utf8 -Path $hookTemplate) -replace "`r`n", "`n"
$installedText = (Read-Utf8 -Path $hookPath) -replace "`r`n", "`n"
Assert-True ($installedText -ceq $templateText) 'hook: conteudo instalado = template normalizado (LF)'
Assert-True ($installedText.StartsWith('#!/bin/sh')) 'hook: shebang presente'
$hookBackups = @(Get-ChildItem -LiteralPath $runHook1.HookBackup -Directory -ErrorAction SilentlyContinue)
Assert-Equal 1 $hookBackups.Count 'hook: hook alheio preservado em backup'
if ($hookBackups.Count -eq 1) {
    Assert-Equal $foreignSha (Get-Sha -Path (Join-Path $hookBackups[0].FullName 'git-hooks\post-commit')) 'hook: bytes originais do hook alheio verificados'
}

$shExe = Get-ShExe
if ($shExe) {
    $shProbe = Invoke-Native -Command $shExe -Arguments @('-n', ($hookPath -replace '\\', '/'))
    Assert-Equal 0 $shProbe.ExitCode ("hook: sintaxe sh valida ({0})" -f $shProbe.Output.Trim())
} else {
    Write-Host '  SKIP  sh nao encontrado; validacao de sintaxe pulada'
}

$runHook2 = Invoke-HooksInstaller -TestEnv $envHook
Assert-Equal 0 $runHook2.ExitCode 'hook: reinstalacao exit 0'
Assert-TextContains $runHook2.Output 'Nada a fazer; post-commit ja instalado' 'hook: reinstalacao idempotente'
Assert-Equal 1 @(Get-ChildItem -LiteralPath $runHook2.HookBackup -Directory -ErrorAction SilentlyContinue).Count 'hook: reinstalacao sem backup novo'
Assert-True ($installedText -ceq ((Read-Utf8 -Path $hookPath) -replace "`r`n", "`n")) 'hook: arquivo nao reescrito na reinstalacao'

Write-Host '== hook: commit nao falha e o sync roda em segundo plano (raizes temporarias) =='

$envHookRun = New-TestEnv -Name 'sync-hook-run'
$runHookInstall = Invoke-HooksInstaller -TestEnv $envHookRun
Assert-Equal 0 $runHookInstall.ExitCode 'hook-run: instalador exit 0'
$previousSyncArgs = $env:WORKFLOWS_SYNC_ARGS
$env:WORKFLOWS_SYNC_ARGS = "-DistributionRoot '$($envHookRun.Dist)' -CodexRoot '$($envHookRun.Codex)' -HermesHome '$($envHookRun.Hermes)' -BackupRoot '$($envHookRun.Backup)' -SkipHermes"
try {
    Write-Utf8 -Path (Join-Path $envHookRun.Repo 'commit-marker.txt') -Text "dispara o post-commit`n"
    $add = Invoke-Native -Command 'git' -Arguments @('-C', $envHookRun.Repo, 'add', '-A')
    Assert-Equal 0 $add.ExitCode 'hook-run: git add ok'
    $commit = Invoke-Native -Command 'git' -Arguments @('-C', $envHookRun.Repo, 'commit', '-q', '-m', 'dispara o hook')
} finally {
    if ($null -ne $previousSyncArgs) { $env:WORKFLOWS_SYNC_ARGS = $previousSyncArgs } else { Remove-Item Env:WORKFLOWS_SYNC_ARGS -ErrorAction SilentlyContinue }
}
Assert-Equal 0 $commit.ExitCode 'hook-run: o commit nao falha por causa do hook'

$hookLogDir = Join-Path $envHookRun.Repo '.local\sync'
$hookVersionFile = Join-Path $envHookRun.Dist 'version.json'
$hookLockDir = Join-Path $hookLogDir '.lock'
for ($i = 0; $i -lt 60; $i++) {
    $logFiles = @(Get-ChildItem -LiteralPath $hookLogDir -Filter '*.log' -ErrorAction SilentlyContinue)
    if ($logFiles.Count -gt 0 -and (Test-Path -LiteralPath $hookVersionFile) -and -not (Test-Path -LiteralPath $hookLockDir)) { break }
    Start-Sleep -Seconds 1
}
$hookLogs = @(Get-ChildItem -LiteralPath $hookLogDir -Filter '*.log' -ErrorAction SilentlyContinue)
Assert-True ($hookLogs.Count -ge 1) 'hook-run: log gravado em .local\sync'
if ($hookLogs.Count -ge 1) {
    $hookLogText = Read-Utf8 -Path $hookLogs[0].FullName
    Assert-TextContains $hookLogText 'post-commit sync start' 'hook-run: log com o inicio da execucao'
    Assert-TextContains $hookLogText 'exit 0' 'hook-run: sync em segundo plano terminou com exit 0'
}
Assert-FileExists -Path $hookVersionFile -Message 'hook-run: sync em segundo plano aplicou a versao nas raizes temporarias'
Assert-True (-not (Test-Path -LiteralPath $hookLockDir)) 'hook-run: lock liberado ao final'
$ignore = Invoke-Native -Command 'git' -Arguments @('-C', $envHookRun.Repo, 'check-ignore', '.local/sync/x.log')
Assert-Equal 0 $ignore.ExitCode 'hook-run: .local/ ignorado no repo (log nao suja o commit)'
$status = Invoke-Native -Command 'git' -Arguments @('-C', $envHookRun.Repo, 'status', '--porcelain')
Assert-True ($status.Output.Trim() -eq '') ("hook-run: arvore limpa apos o commit ({0})" -f $status.Output.Trim())

Write-Host '== hook fila: commits durante a rodada enfileiram, consolidam no ultimo e nada e descartado =='

$envQueue = New-TestEnv -Name 'sync-hook-queue'
Set-StubSync -TestEnv $envQueue
$runInstallQueue = Invoke-HooksInstaller -TestEnv $envQueue
$previousSyncArgsNew = $env:WORKFLOWS_SYNC_ARGS
$previousMaxRoundsNew = $env:WORKFLOWS_SYNC_MAX_ROUNDS
Remove-Item Env:WORKFLOWS_SYNC_ARGS -ErrorAction SilentlyContinue
Remove-Item Env:WORKFLOWS_SYNC_MAX_ROUNDS -ErrorAction SilentlyContinue
try {
    Assert-Equal 0 $runInstallQueue.ExitCode 'hook fila: instalador exit 0'
    New-StubStateFile -TestEnv $envQueue -Name 'round-1.gate'

    $commitQ1 = Invoke-FixtureCommit -TestEnv $envQueue -Message 'fila: commit 1'
    Assert-Equal 0 $commitQ1.ExitCode 'hook fila: commit 1 nao falha'
    Assert-True (Wait-Until { (Get-StubCounter -TestEnv $envQueue -Pattern 'round 1 start') -ge 1 }) 'hook fila: rodada 1 iniciou (lenta, com gate)'

    # dois commits durante a rodada 1: cada um enfileira, nenhum roda nem descarta
    $commitQ2 = Invoke-FixtureCommit -TestEnv $envQueue -Message 'fila: commit 2'
    $commitQ3 = Invoke-FixtureCommit -TestEnv $envQueue -Message 'fila: commit 3'
    Assert-Equal 0 $commitQ2.ExitCode 'hook fila: commit 2 nao falha'
    Assert-Equal 0 $commitQ3.ExitCode 'hook fila: commit 3 nao falha'
    Assert-True (Wait-Until { (Get-DeferredCount -TestEnv $envQueue) -ge 2 }) 'hook fila: os dois gatilhos foram enfileirados'
    Assert-Equal 2 (Get-DeferredCount -TestEnv $envQueue) 'hook fila: duas linhas de defer'
    Assert-TextContains (Read-Utf8 -Path (Join-Path (Get-HookSyncDir -TestEnv $envQueue) 'skipped.log')) 'sync deferred: trigger queued during active run' 'hook fila: defer registrado com a mensagem nova'
    Assert-Equal 1 (Get-StubCounter -TestEnv $envQueue -Pattern ' start ') 'hook fila: uma unica rodada ativa durante a fila'

    # libera a rodada 1: o dono do lock consome a fila e roda de novo
    New-StubStateFile -TestEnv $envQueue -Name 'round-1.release'
    Assert-True (Wait-Until { (Get-StubCounter -TestEnv $envQueue -Pattern 'round 2 start') -ge 1 }) 'hook fila: rodada 2 iniciou para consumir a fila'
    Assert-True (Wait-Until { (Get-StubCounter -TestEnv $envQueue -Pattern 'round 2 end exit=0') -ge 1 }) 'hook fila: rodada 2 concluiu com sucesso'
    $lockDirQ = Join-Path (Get-HookSyncDir -TestEnv $envQueue) '.lock'
    Assert-True (Wait-Until { -not (Test-Path -LiteralPath $lockDirQ) }) 'hook fila: lock liberado ao final'
    Assert-Equal 2 (Get-StubCounter -TestEnv $envQueue -Pattern ' start ') 'hook fila: exatamente 2 rodadas (fila consolidada, sem repeticao)'
    Assert-True (-not (Test-Path -LiteralPath (Join-Path (Get-HookSyncDir -TestEnv $envQueue) '.pending'))) 'hook fila: nenhum marcador pendente sobrou'

    $deferredTextQ = Read-Utf8 -Path (Join-Path (Get-HookSyncDir -TestEnv $envQueue) 'skipped.log')
    Assert-True (-not $deferredTextQ.Contains('previous run still active')) 'hook fila: mensagem antiga de descarte nao existe'
    Assert-Equal 0 @(Get-StubRuns -TestEnv $envQueue | Where-Object { $_ -match ' start ' -and $_ -notmatch 'skipahk=True' }).Count 'hook fila: -SkipAhk sempre passado ao sync'

    $hookLogsQ = @(Get-HookInvocationLogs -TestEnv $envQueue)
    Assert-Equal 1 $hookLogsQ.Count 'hook fila: um unico log de invocacao'
    if ($hookLogsQ.Count -ge 1) {
        $hookLogQ = Read-Utf8 -Path $hookLogsQ[0].FullName
        Assert-TextContains $hookLogQ 'post-commit sync start (repo' 'hook fila: log com o inicio da rodada 1'
        Assert-TextContains $hookLogQ 'sync requeued: trigger queued during the run; starting round 2' 'hook fila: log registra a releitura da fila'
        Assert-TextContains $hookLogQ 'post-commit sync end (exit 0)' 'hook fila: rodadas terminam com exit 0'
    }
    $headQ = Get-FixtureValue -Repo $envQueue.Repo -Arguments @('rev-parse', '--short', 'HEAD')
    Assert-Equal $headQ (Read-StubVersion -TestEnv $envQueue).commit 'hook fila: registro de versao = ultimo commit'

    Write-Host '== hook falha: exit != 0 logado, sem sucesso incompleto, sem retry do mesmo conteudo =='

    $envHookFail = New-TestEnv -Name 'sync-hook-fail'
    Set-StubSync -TestEnv $envHookFail
    $runInstallFail = Invoke-HooksInstaller -TestEnv $envHookFail
    Assert-Equal 0 $runInstallFail.ExitCode 'hook falha: instalador exit 0'
    New-StubStateFile -TestEnv $envHookFail -Name 'round-1.gate'
    New-StubStateFile -TestEnv $envHookFail -Name 'round-1.exit' -Text '1'

    $commitF1 = Invoke-FixtureCommit -TestEnv $envHookFail -Message 'falha: commit 1'
    Assert-Equal 0 $commitF1.ExitCode 'hook falha: commit 1 nao falha'
    Assert-True (Wait-Until { (Get-StubCounter -TestEnv $envHookFail -Pattern 'round 1 start') -ge 1 }) 'hook falha: rodada 1 iniciou'
    $commitF2 = Invoke-FixtureCommit -TestEnv $envHookFail -Message 'falha: commit 2'
    Assert-Equal 0 $commitF2.ExitCode 'hook falha: commit 2 nao falha'
    Assert-True (Wait-Until { (Get-DeferredCount -TestEnv $envHookFail) -ge 1 }) 'hook falha: gatilho enfileirado durante a rodada que falha'
    New-StubStateFile -TestEnv $envHookFail -Name 'round-1.release'
    Assert-True (Wait-Until { (Get-StubCounter -TestEnv $envHookFail -Pattern 'round 1 end exit=1') -ge 1 }) 'hook falha: rodada 1 termina com exit 1'
    Assert-True (Wait-Until { (Get-StubCounter -TestEnv $envHookFail -Pattern 'round 2 end exit=0') -ge 1 }) 'hook falha: rodada 2 consome a fila da rodada que falhou'
    $lockDirF = Join-Path (Get-HookSyncDir -TestEnv $envHookFail) '.lock'
    Assert-True (Wait-Until { -not (Test-Path -LiteralPath $lockDirF) }) 'hook falha: lock liberado apos a fila'
    $logTextsF = @(Get-HookInvocationLogs -TestEnv $envHookFail | ForEach-Object { Read-Utf8 -Path $_.FullName })
    $logRound12 = @($logTextsF | Where-Object { $_.Contains('round 1)') })
    Assert-Equal 1 $logRound12.Count 'hook falha: um log para a invocacao com falha e resgate'
    if ($logRound12.Count -ge 1) {
        $failIndex = $logRound12[0].IndexOf('post-commit sync end (exit 1)')
        $okIndex = $logRound12[0].IndexOf('post-commit sync end (exit 0)')
        Assert-True ($failIndex -ge 0) 'hook falha: falha registrada no log (exit 1)'
        Assert-True (($okIndex -ge 0) -and ($okIndex -gt $failIndex)) 'hook falha: sucesso registrado depois da falha'
    }
    $headF1 = Get-FixtureValue -Repo $envHookFail.Repo -Arguments @('rev-parse', '--short', 'HEAD')
    Assert-Equal $headF1 (Read-StubVersion -TestEnv $envHookFail).commit 'hook falha: registro de versao = commit da fila resgatada'

    # proximo gatilho com falha isolada (sem fila): uma rodada so, sem retry, sem sucesso falso
    New-StubStateFile -TestEnv $envHookFail -Name 'round-3.exit' -Text '1'
    $commitF3 = Invoke-FixtureCommit -TestEnv $envHookFail -Message 'falha: commit 3'
    Assert-Equal 0 $commitF3.ExitCode 'hook falha: commit 3 nao falha'
    Assert-True (Wait-Until { (Get-StubCounter -TestEnv $envHookFail -Pattern 'round 3 end exit=1') -ge 1 }) 'hook falha: rodada 3 terminou com exit 1'
    Assert-True (Wait-Until { -not (Test-Path -LiteralPath $lockDirF) }) 'hook falha: lock liberado apos a rodada que falhou'
    Assert-Equal 3 (Get-StubCounter -TestEnv $envHookFail -Pattern ' start ') 'hook falha: nenhum retry automatico do mesmo conteudo'
    $versionF3 = Read-StubVersion -TestEnv $envHookFail
    $headF3 = Get-FixtureValue -Repo $envHookFail.Repo -Arguments @('rev-parse', '--short', 'HEAD')
    Assert-Equal $headF1 $versionF3.commit 'hook falha: falha nao vira sucesso incompleto no registro'
    Assert-True ($headF3 -ne $versionF3.commit) 'hook falha: HEAD novo ainda nao anunciado como aplicado'

    # novo gatilho depois da falha roda com sucesso
    $commitF4 = Invoke-FixtureCommit -TestEnv $envHookFail -Message 'falha: commit 4'
    Assert-Equal 0 $commitF4.ExitCode 'hook falha: commit 4 nao falha'
    Assert-True (Wait-Until { (Get-StubCounter -TestEnv $envHookFail -Pattern 'round 4 end exit=0') -ge 1 }) 'hook falha: novo gatilho roda com sucesso'
    Assert-True (Wait-Until { -not (Test-Path -LiteralPath $lockDirF) }) 'hook falha: lock liberado ao final'
    Assert-Equal 4 (Get-StubCounter -TestEnv $envHookFail -Pattern ' start ') 'hook falha: uma rodada por gatilho no total'
    $headF4 = Get-FixtureValue -Repo $envHookFail.Repo -Arguments @('rev-parse', '--short', 'HEAD')
    Assert-Equal $headF4 (Read-StubVersion -TestEnv $envHookFail).commit 'hook falha: versao final = ultimo commit'

    Write-Host '== hook lock stale: lock fresco enfileira; lock velho e recuperado no proximo gatilho =='

    $envStale = New-TestEnv -Name 'sync-hook-stale'
    Set-StubSync -TestEnv $envStale
    $runInstallStale = Invoke-HooksInstaller -TestEnv $envStale
    Assert-Equal 0 $runInstallStale.ExitCode 'hook stale: instalador exit 0'
    $syncDirS = Get-HookSyncDir -TestEnv $envStale
    $lockDirS = Join-Path $syncDirS '.lock'
    $pendingS = Join-Path $syncDirS '.pending'

    # lock fresco de outro processo: o commit enfileira em vez de descartar
    New-Item -ItemType Directory -Force -Path $lockDirS | Out-Null
    $commitS1 = Invoke-FixtureCommit -TestEnv $envStale -Message 'stale: lock fresco'
    Assert-Equal 0 $commitS1.ExitCode 'hook stale: commit com lock fresco nao falha'
    Assert-True (Wait-Until { (Get-DeferredCount -TestEnv $envStale) -ge 1 }) 'hook stale: lock fresco enfileira o gatilho'
    Assert-Equal 0 (Get-StubCounter -TestEnv $envStale -Pattern ' start ') 'hook stale: nenhuma rodada enquanto o lock esta vivo'
    Assert-True (Test-Path -LiteralPath $pendingS) 'hook stale: marcador de pendencia presente (sem descarte)'

    # lock envelhecido (>10 min): o proximo gatilho retoma e consome a pendencia
    (Get-Item -LiteralPath $lockDirS).LastWriteTime = (Get-Date).AddMinutes(-15)
    $commitS2 = Invoke-FixtureCommit -TestEnv $envStale -Message 'stale: lock velho'
    Assert-Equal 0 $commitS2.ExitCode 'hook stale: commit com lock velho nao falha'
    Assert-True (Wait-Until { (Get-StubCounter -TestEnv $envStale -Pattern 'round 1 end exit=0') -ge 1 }) 'hook stale: lock velho recuperado e sync rodou'
    Assert-True (Wait-Until { -not (Test-Path -LiteralPath $lockDirS) }) 'hook stale: lock liberado'
    Assert-Equal 1 (Get-StubCounter -TestEnv $envStale -Pattern ' start ') 'hook stale: exatamente uma rodada'
    Assert-True (-not (Test-Path -LiteralPath $pendingS)) 'hook stale: pendencia consumida pela rodada de recuperacao'
    Assert-Equal 1 (Get-DeferredCount -TestEnv $envStale) 'hook stale: so o lock fresco gerou linha de defer'
    $headS = Get-FixtureValue -Repo $envStale.Repo -Arguments @('rev-parse', '--short', 'HEAD')
    Assert-Equal $headS (Read-StubVersion -TestEnv $envStale).commit 'hook stale: versao final = ultimo commit'

    Write-Host '== hook teto: cap de rodadas respeitado, gatilho mantido e consumido pelo proximo =='

    $envCap = New-TestEnv -Name 'sync-hook-cap'
    Set-StubSync -TestEnv $envCap
    $runInstallCap = Invoke-HooksInstaller -TestEnv $envCap
    Assert-Equal 0 $runInstallCap.ExitCode 'hook teto: instalador exit 0'
    New-StubStateFile -TestEnv $envCap -Name 'autopending'
    $env:WORKFLOWS_SYNC_MAX_ROUNDS = '3'
    $commitC1 = Invoke-FixtureCommit -TestEnv $envCap -Message 'teto: commit 1'
    Assert-Equal 0 $commitC1.ExitCode 'hook teto: commit 1 nao falha'
    Assert-True (Wait-Until { (Get-StubCounter -TestEnv $envCap -Pattern 'round 3 end exit=0') -ge 1 }) 'hook teto: terceira rodada concluida'
    $lockDirC = Join-Path (Get-HookSyncDir -TestEnv $envCap) '.lock'
    Assert-True (Wait-Until { -not (Test-Path -LiteralPath $lockDirC) }) 'hook teto: lock liberado no cap'
    Assert-Equal 3 (Get-StubCounter -TestEnv $envCap -Pattern ' start ') 'hook teto: cap de 3 rodadas respeitado (sem repeticao infinita)'
    $pendingC = Join-Path (Get-HookSyncDir -TestEnv $envCap) '.pending'
    Assert-True (Test-Path -LiteralPath $pendingC) 'hook teto: gatilho mantido para a proxima rodada (sem perda)'
    $hookLogsC = @(Get-HookInvocationLogs -TestEnv $envCap | ForEach-Object { Read-Utf8 -Path $_.FullName })
    Assert-TextContains ($hookLogsC -join "`n") 'sync deferred: round cap (3) reached; trigger kept for the next run' 'hook teto: cap declarado no log'

    # o proximo gatilho consome o marcador mantido
    Remove-Item -LiteralPath (Join-Path $envCap.Repo '.local\stub\autopending') -Force
    $commitC2 = Invoke-FixtureCommit -TestEnv $envCap -Message 'teto: commit 2'
    Assert-Equal 0 $commitC2.ExitCode 'hook teto: commit 2 nao falha'
    Assert-True (Wait-Until { (Get-StubCounter -TestEnv $envCap -Pattern 'round 4 end exit=0') -ge 1 }) 'hook teto: proximo gatilho roda com sucesso'
    Assert-True (Wait-Until { -not (Test-Path -LiteralPath $lockDirC) }) 'hook teto: lock liberado ao final'
    Assert-Equal 4 (Get-StubCounter -TestEnv $envCap -Pattern ' start ') 'hook teto: uma rodada nova para o novo gatilho'
    Assert-True (-not (Test-Path -LiteralPath $pendingC)) 'hook teto: marcador mantido foi consumido'
} finally {
    if ($null -ne $previousSyncArgsNew) { $env:WORKFLOWS_SYNC_ARGS = $previousSyncArgsNew } else { Remove-Item Env:WORKFLOWS_SYNC_ARGS -ErrorAction SilentlyContinue }
    if ($null -ne $previousMaxRoundsNew) { $env:WORKFLOWS_SYNC_MAX_ROUNDS = $previousMaxRoundsNew } else { Remove-Item Env:WORKFLOWS_SYNC_MAX_ROUNDS -ErrorAction SilentlyContinue }
}

Write-Host '== escopo: .local/ ignorado no repo real e HOME real intocado =='

$realIgnore = Invoke-Native -Command 'git' -Arguments @('-C', $repoRoot, 'check-ignore', '.local/sync/x.log')
Assert-Equal 0 $realIgnore.ExitCode '.local/ ja ignorado pelo .gitignore do repositorio real'
$realSyncAfter = @(Get-RealSyncSnapshot -Dir $realSyncDir)
Assert-True ((Compare-Object $realSyncBefore $realSyncAfter | Measure-Object).Count -eq 0) 'nenhum arquivo criado ou alterado em .local\sync do repositorio real'
if ($null -ne $realCodexSha) {
    Assert-Equal $realCodexSha (Get-Sha -Path $realCodexAgents) 'HOME real: ~/.codex/AGENTS.md intocado desde o inicio da suite'
}
if ($null -ne $realDistVersionSha) {
    Assert-Equal $realDistVersionSha (Get-Sha -Path $realDistVersion) 'HOME real: version.json da distribuicao real intocado'
} else {
    Assert-True (-not (Test-Path -LiteralPath $realDistVersion)) 'HOME real: nenhum version.json criado na distribuicao real'
}
Assert-Equal $realBackupsCount @(Get-ChildItem -LiteralPath $realBackupsRoot -Directory -ErrorAction SilentlyContinue).Count 'HOME real: nenhum backup novo em ~/.workflows-backups'

Complete-Tests -Suite 'sync-delivery'
