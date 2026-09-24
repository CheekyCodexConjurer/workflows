#Requires -Version 5.1
# Suite do helper scripts\install-hermes.ps1: origem de skills na distribuicao validada
# (-DistributionRoot), leitura pela saida oficial em JSON (caminho com acento e espaco
# sobrevive byte a byte a duas execucoes), idempotencia, preservacao do config.yaml
# (comentarios, chaves nao relacionadas, entradas existentes), backup verificado por
# origem, escopo de trust (-SkipTrust), sentinela por variavel de ambiente, preflight
# (config.yaml, distribuicao ausente/incompleta/dentro do repo, sobreposicao de raizes)
# e o invariante de que o config.yaml do HOME real e a distribuicao real de skills
# (%USERPROFILE%\.agents\skills) nunca mudam. Tudo em raizes temporarias: o HOME real
# do Hermes nunca e tocado.
. "$PSScriptRoot\Common.ps1"

$repo              = Split-Path -Parent $PSScriptRoot
$helperPath        = Join-Path $repo 'scripts\install-hermes.ps1'
$fixturePath       = Join-Path $repo 'tests\fixtures\hermes\config.yaml'
$accentFixturePath = Join-Path $repo 'tests\fixtures\hermes\config-accented.yaml'
$powerShellExe     = Join-Path $PSHOME 'powershell.exe'
$hermesHomeEnv     = $env:HERMES_HOME
$repoSkills        = Join-Path $repo '.agents\skills'

# Este script fica em ASCII (o Windows PowerShell 5.1 le .ps1 sem BOM como ANSI): os
# acentos do caso de regressao sao montados por code point.
$ccedilla = [string][char]0x00E7
$atilde   = [string][char]0x00E3
$accentedEntry = 'D:\skills com acento ' + $ccedilla + $atilde + 'o'
$boxDrawing    = [string][char]0x251C

function Read-Utf8 {
    param([Parameter(Mandatory)][string]$Path)
    return [IO.File]::ReadAllText($Path, (New-Object System.Text.UTF8Encoding($false)))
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

function Get-TreeFingerprintHash {
    param([Parameter(Mandatory)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return '' }
    $parts = @()
    foreach ($file in @(Get-ChildItem -LiteralPath $Path -Recurse -File -ErrorAction SilentlyContinue | Sort-Object FullName)) {
        $relative = $file.FullName.Substring($Path.Length)
        $parts += ("{0}:{1}" -f $relative, (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash)
    }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($parts -join "`n")))
    } finally {
        $sha.Dispose()
    }
    return ([BitConverter]::ToString($bytes) -replace '-', '')
}

function New-DistributionRoot {
    param([Parameter(Mandatory)][string]$Parent)
    $root = Join-Path $Parent 'distribution'
    foreach ($name in @('workflows', 'codegraph', 'evidence-first')) {
        $skillDir = Join-Path $root $name
        New-Item -ItemType Directory -Force -Path $skillDir | Out-Null
        Write-Utf8 -Path (Join-Path $skillDir 'SKILL.md') -Text ("---`nname: {0}`n---`n`n# {0}`n" -f $name)
    }
    return $root
}

function New-HermesHome {
    param([string]$Name = 'hermes-home', [string]$ConfigText = '', [string]$DistributionRoot)
    $root = New-TempRoot -Name $Name
    $homeDir = Join-Path $root 'home'
    New-Item -ItemType Directory -Force -Path $homeDir | Out-Null
    if (-not $ConfigText) { $ConfigText = Read-Utf8 -Path $fixturePath }
    Write-Utf8 -Path (Join-Path $homeDir 'config.yaml') -Text $ConfigText
    if (-not $DistributionRoot) { $DistributionRoot = New-DistributionRoot -Parent $root }
    return [pscustomobject]@{
        Root         = $root
        Home         = $homeDir
        Backup       = (Join-Path $root 'backup')
        Distribution = $DistributionRoot
    }
}

function Get-HermesExe {
    $command = Get-Command hermes -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $command) { return $null }
    if ($command.Path) { return $command.Path }
    return $command.Source
}

# Le valor de uma chave pelo dump do CLI (comentarios e formato humano). A saida do CLI
# e UTF-8: sem este ajuste o PowerShell 5.1 decodifica com o codepage OEM e acentos
# viram lixo antes de qualquer comparacao.
function Invoke-HermesCliValue {
    param([Parameter(Mandatory)][string]$HomeDir, [Parameter(Mandatory)][string]$Key, [Parameter(Mandatory)][string]$Exe)
    return Invoke-HermesCliRaw -HomeDir $HomeDir -Exe $Exe -Arguments @('config', 'get', $Key)
}

# Le valor de uma chave pela saida estruturada oficial (JSON) e converte para objeto.
function Invoke-HermesCliJson {
    param([Parameter(Mandatory)][string]$HomeDir, [Parameter(Mandatory)][string]$Key, [Parameter(Mandatory)][string]$Exe)
    $run = Invoke-HermesCliRaw -HomeDir $HomeDir -Exe $Exe -Arguments @('config', 'get', $Key, '--json')
    $value = $null
    if ($run.ExitCode -eq 0 -and $run.Output -ne '') { $value = $run.Output | ConvertFrom-Json }
    return [pscustomobject]@{ Output = $run.Output; Value = $value; ExitCode = $run.ExitCode }
}

function Invoke-HermesCliRaw {
    param([Parameter(Mandatory)][string]$HomeDir, [Parameter(Mandatory)][string]$Exe, [Parameter(Mandatory)][string[]]$Arguments)
    $previous = $env:HERMES_HOME
    $previousEncoding = [Console]::OutputEncoding
    $env:HERMES_HOME = $HomeDir
    try {
        try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch { }
        $output = & $Exe @Arguments 2>&1 | Out-String
        $code = $LASTEXITCODE
    } finally {
        try { [Console]::OutputEncoding = $previousEncoding } catch { }
        if ($null -ne $previous) { $env:HERMES_HOME = $previous } else { Remove-Item Env:HERMES_HOME -ErrorAction SilentlyContinue }
    }
    return [pscustomobject]@{ Output = ($output -replace "`r`n", "`n").Trim(); ExitCode = $code }
}

function Invoke-HermesInstall {
    param([Parameter(Mandatory)][pscustomobject]$TestEnv, [string[]]$ExtraArgs = @(), [switch]$OmitHome)
    $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $helperPath)
    if (-not $OmitHome) { $arguments += @('-HermesHome', $TestEnv.Home) }
    $arguments += @('-BackupRoot', $TestEnv.Backup, '-RepoRoot', $repo)
    if ($TestEnv.PSObject.Properties['Distribution']) { $arguments += @('-DistributionRoot', $TestEnv.Distribution) }
    $arguments += $ExtraArgs
    $output = & $powerShellExe @arguments 2>&1 | Out-String
    return @{ Output = $output; ExitCode = $LASTEXITCODE }
}

function Assert-ConfigLine {
    param([Parameter(Mandatory)][string]$ConfigText, [Parameter(Mandatory)][string]$Line, [string]$Message)
    if (-not $Message) { $Message = "config preserva: $Line" }
    Assert-True ($ConfigText.Contains($Line)) $Message
}

# Invariante da suite: o config.yaml do HOME real nao pode mudar nem um byte,
# nem por acidente de isolamento de ambiente. Hash capturado antes de tudo.
$realConfigPath  = $null
$realOriginalSha = $null
if ($hermesHomeEnv) {
    $candidate = Join-Path $hermesHomeEnv 'config.yaml'
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        $realConfigPath  = $candidate
        $realOriginalSha = (Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash
    }
}

$realBackupsDir = $null
$realBackupsBefore = 0
if ($hermesHomeEnv) {
    $candidateDir = Join-Path $hermesHomeEnv 'backups\config'
    if (Test-Path -LiteralPath $candidateDir) {
        $realBackupsDir = $candidateDir
        $realBackupsBefore = @(Get-ChildItem -LiteralPath $candidateDir -File -ErrorAction SilentlyContinue).Count
    }
}

# Invariante adicional: a distribuicao real nunca e tocada (o helper sempre roda com
# -DistributionRoot explicito apontando para uma raiz temporaria).
$realDistributionPath = $null
$realDistributionBefore = $null
if ($env:USERPROFILE) {
    $candidate = Join-Path (Join-Path $env:USERPROFILE '.agents') 'skills'
    if (Test-Path -LiteralPath $candidate -PathType Container) {
        $realDistributionPath = $candidate
        $realDistributionBefore = Get-TreeFingerprintHash -Path $candidate
    }
}

$hermesExe = Get-HermesExe
if (-not $hermesExe) {
    Write-Host '  SKIP  CLI `hermes` nao encontrada no PATH; suite do helper nao pode rodar'
    Complete-Tests -Suite 'hermes-install'
}

Write-Host '== preflight: config.yaml ausente falha antes de escrever =='

$emptyRoot = New-TempRoot -Name 'hermes-empty'
$emptyEnv = [pscustomobject]@{
    Root         = $emptyRoot
    Home         = $emptyRoot
    Backup       = (Join-Path $emptyRoot 'backup')
    Distribution = (New-DistributionRoot -Parent $emptyRoot)
}
$emptyRun = Invoke-HermesInstall -TestEnv $emptyEnv
Assert-True ($emptyRun.ExitCode -ne 0) 'preflight: exit code diferente de 0 sem config.yaml'
Assert-TextContains $emptyRun.Output 'config.yaml do Hermes ausente' 'preflight: mensagem clara sobre o config.yaml ausente'
Assert-True (-not (Test-Path -LiteralPath (Join-Path $emptyRoot 'backup'))) 'preflight: nenhum backup criado sem escrita'

Write-Host '== preflight: distribuicao ausente/incompleta/dentro do repo falha antes de escrever =='

$distHome = New-HermesHome -Name 'hermes-dist-preflight'
$distHomeSha = Get-Sha -Path (Join-Path $distHome.Home 'config.yaml')

$missingEnv = [pscustomobject]@{
    Root         = $distHome.Root
    Home         = $distHome.Home
    Backup       = $distHome.Backup
    Distribution = (Join-Path $distHome.Root 'distribuicao-ausente')
}
$missingRun = Invoke-HermesInstall -TestEnv $missingEnv
Assert-True ($missingRun.ExitCode -ne 0) 'preflight: distribuicao ausente falha'
Assert-TextContains $missingRun.Output 'Distribuicao de skills ausente' 'preflight: mensagem clara sobre a distribuicao ausente'

$incompleteDist = Join-Path $distHome.Root 'distribuicao-incompleta'
New-Item -ItemType Directory -Force -Path (Join-Path $incompleteDist 'workflows') | Out-Null
Write-Utf8 -Path (Join-Path $incompleteDist 'workflows\SKILL.md') -Text "# workflows`n"
$incompleteEnv = [pscustomobject]@{
    Root         = $distHome.Root
    Home         = $distHome.Home
    Backup       = $distHome.Backup
    Distribution = $incompleteDist
}
$incompleteRun = Invoke-HermesInstall -TestEnv $incompleteEnv
Assert-True ($incompleteRun.ExitCode -ne 0) 'preflight: distribuicao sem as tres skills falha'
Assert-TextContains $incompleteRun.Output 'Skill ausente na distribuicao' 'preflight: mensagem clara sobre skill ausente na distribuicao'

$insideEnv = [pscustomobject]@{
    Root         = $distHome.Root
    Home         = $distHome.Home
    Backup       = $distHome.Backup
    Distribution = $repoSkills
}
$insideRun = Invoke-HermesInstall -TestEnv $insideEnv
Assert-True ($insideRun.ExitCode -ne 0) 'preflight: distribuicao dentro do repositorio falha'
Assert-TextContains $insideRun.Output 'DistributionRoot nao pode ser igual a nem estar dentro de RepoRoot' 'preflight: mensagem clara sobre distribuicao dentro do repo'

Assert-Equal $distHomeSha (Get-Sha -Path (Join-Path $distHome.Home 'config.yaml')) 'preflight: config intacto apos as falhas de distribuicao'
Assert-True (-not (Test-Path -LiteralPath $distHome.Backup)) 'preflight: nenhum backup criado nas falhas de distribuicao'

Write-Host '== preflight: sobreposicao de raizes falha antes de escrever =='

$overlapHome = New-HermesHome -Name 'hermes-overlap'
$overlapBefore = Get-Sha -Path (Join-Path $overlapHome.Home 'config.yaml')
$overlapEnv = [pscustomobject]@{
    Root         = $overlapHome.Root
    Home         = $overlapHome.Home
    Backup       = (Join-Path $repo 'tmp-backups')
    Distribution = $overlapHome.Distribution
}
$overlapRun = Invoke-HermesInstall -TestEnv $overlapEnv
Assert-True ($overlapRun.ExitCode -ne 0) 'preflight: BackupRoot dentro do repo falha'
Assert-TextContains $overlapRun.Output 'BackupRoot nao pode ser igual a nem estar dentro de RepoRoot' 'preflight: erro claro na sobreposicao'
Assert-True (-not (Test-Path -LiteralPath (Join-Path $repo 'tmp-backups'))) 'preflight: nenhum diretorio de backup criado no repo'
Assert-Equal $overlapBefore (Get-Sha -Path (Join-Path $overlapHome.Home 'config.yaml')) 'preflight: config do home temporario intacto'

Write-Host '== primeira execucao: configura a origem na distribuicao e faz backup verificado =='

$env1 = New-HermesHome -Name 'hermes-install'
$originalBytes = Get-Sha -Path (Join-Path $env1.Home 'config.yaml')
$run1 = Invoke-HermesInstall -TestEnv $env1
Assert-Equal 0 $run1.ExitCode ("primeira execucao: exit code 0 ({0})" -f $run1.Output.Trim().Split("`n")[-1])
Assert-TextContains $run1.Output 'Validacao OK' 'primeira execucao: validacao sem problemas'
Assert-TextContains $run1.Output 'skills.external_dirs += ' 'primeira execucao: relata a origem adicionada'
Assert-TextContains $run1.Output $env1.Distribution 'primeira execucao: relata a distribuicao'
Assert-TextContains $run1.Output 'platform_toolsets.cli' 'primeira execucao: relata o toolset do CLI'
Assert-TextContains $run1.Output 'Backup:' 'primeira execucao: informa o diretorio de backup'

$configText = Read-Utf8 -Path (Join-Path $env1.Home 'config.yaml')
Assert-ConfigLine -ConfigText $configText -Line '# Fixture realista do config.yaml do Hermes' -Message 'preservacao: comentario do topo intacto'
Assert-ConfigLine -ConfigText $configText -Line 'creation_nudge_interval: 15' -Message 'preservacao: valor nao relacionado em skills intacto'
Assert-ConfigLine -ConfigText $configText -Line 'provider: commandcode' -Message 'preservacao: model.provider intacto'
Assert-ConfigLine -ConfigText $configText -Line 'mode: smart' -Message 'preservacao: approvals.mode intacto'
Assert-ConfigLine -ConfigText $configText -Line 'telegram: [hermes-telegram]' -Message 'preservacao: platform_toolsets.telegram intacto'
Assert-ConfigLine -ConfigText $configText -Line 'uvx' -Message 'preservacao: servidor MCP pessoal intacto'

$externalDirs = Invoke-HermesCliJson -HomeDir $env1.Home -Key 'skills.external_dirs' -Exe $hermesExe
Assert-Equal 0 $externalDirs.ExitCode 'external_dirs: chave presente apos a execucao'
Assert-True (@($externalDirs.Value) -ccontains 'D:\shared\skills') 'external_dirs: entrada existente preservada'
Assert-True (@($externalDirs.Value) -ccontains $env1.Distribution) 'origem: external_dirs aponta para a distribuicao'
Assert-True (-not ($externalDirs.Output.Contains($repoSkills))) 'origem: external_dirs nao contem o repositorio'
Assert-True (@($externalDirs.Value).Count -eq 2) 'origem: external_dirs tem exatamente duas entradas (preservada + distribuicao)'

$writeApproval = Invoke-HermesCliValue -HomeDir $env1.Home -Key 'skills.write_approval' -Exe $hermesExe
Assert-True ($writeApproval.Output -match '(?i)^true$') 'write_approval: ligado'

$trusted = Invoke-HermesCliJson -HomeDir $env1.Home -Key 'skills.trusted_project_dirs' -Exe $hermesExe
Assert-True ($trusted.ExitCode -ne 0 -or -not ($trusted.Output.Contains($repo))) 'origem: repositorio nao esta confiado'

$mcpChecks = @{
    'mcp_servers.codegraph.command'         = 'codegraph'
    'mcp_servers.codegraph.timeout'         = '120'
    'mcp_servers.codegraph.connect_timeout' = '60'
}
foreach ($key in $mcpChecks.Keys) {
    $value = Invoke-HermesCliValue -HomeDir $env1.Home -Key $key -Exe $hermesExe
    Assert-Equal 0 $value.ExitCode ("mcp: {0} presente" -f $key)
    Assert-True ($value.Output -match [regex]::Escape($mcpChecks[$key])) ("mcp: {0} = {1}" -f $key, $mcpChecks[$key])
}
$mcpArgs = Invoke-HermesCliValue -HomeDir $env1.Home -Key 'mcp_servers.codegraph.args' -Exe $hermesExe
Assert-TextContains $mcpArgs.Output 'serve' 'mcp: args contem serve'
Assert-TextContains $mcpArgs.Output '--mcp' 'mcp: args contem --mcp'
$mcpEnabled = Invoke-HermesCliValue -HomeDir $env1.Home -Key 'mcp_servers.codegraph.enabled' -Exe $hermesExe
Assert-True ($mcpEnabled.Output -match '(?i)^true$') 'mcp: codegraph enabled'
$mcpTime = Invoke-HermesCliValue -HomeDir $env1.Home -Key 'mcp_servers.time.command' -Exe $hermesExe
Assert-TextContains $mcpTime.Output 'uvx' 'mcp: servidor pessoal preservado'

$cliToolsets = Invoke-HermesCliValue -HomeDir $env1.Home -Key 'platform_toolsets.cli' -Exe $hermesExe
Assert-TextContains $cliToolsets.Output 'hermes-cli' 'toolset: hermes-cli preservado'
Assert-TextContains $cliToolsets.Output 'mcp-codegraph' 'toolset: mcp-codegraph adicionado'

$backupEntries = @(Get-ChildItem -LiteralPath $env1.Backup -Directory -ErrorAction SilentlyContinue)
Assert-Equal 1 $backupEntries.Count 'backup: exatamente um diretorio de backup'
if ($backupEntries.Count -eq 1) {
    $backupConfig = Join-Path $backupEntries[0].FullName 'hermes\config.yaml'
    Assert-FileExists -Path $backupConfig -Message 'backup: config.yaml na origem hermes'
    Assert-Equal $originalBytes (Get-Sha -Path $backupConfig) 'backup: bytes originais verificados (SHA256)'
}

Write-Host '== segunda execucao: idempotencia sem backup novo =='

$beforeSecond = Get-Sha -Path (Join-Path $env1.Home 'config.yaml')
$run2 = Invoke-HermesInstall -TestEnv $env1
Assert-Equal 0 $run2.ExitCode 'segunda execucao: exit code 0'
Assert-TextContains $run2.Output 'Nada a fazer' 'segunda execucao: nada a fazer'
Assert-Equal $beforeSecond (Get-Sha -Path (Join-Path $env1.Home 'config.yaml')) 'segunda execucao: config byte-identico'
Assert-Equal 1 @(Get-ChildItem -LiteralPath $env1.Backup -Directory -ErrorAction SilentlyContinue).Count 'segunda execucao: nenhum backup novo'

Write-Host '== sentinela por ambiente: HERMES_HOME herdado nao e alcancado =='

$envA = New-HermesHome -Name 'hermes-explicit'
$envB = New-HermesHome -Name 'hermes-sentinel'
$sentinelBefore = Get-Sha -Path (Join-Path $envB.Home 'config.yaml')
$env:HERMES_HOME = $envB.Home
try {
    $runSentinel = Invoke-HermesInstall -TestEnv $envA
} finally {
    if ($null -ne $hermesHomeEnv) { $env:HERMES_HOME = $hermesHomeEnv } else { Remove-Item Env:HERMES_HOME -ErrorAction SilentlyContinue }
}
Assert-Equal 0 $runSentinel.ExitCode 'sentinela: execucao com -HermesHome explicito termina bem'
Assert-Equal $sentinelBefore (Get-Sha -Path (Join-Path $envB.Home 'config.yaml')) 'sentinela: HOME apontado pela env permanece intacto'
Assert-True (-not (Test-Path -LiteralPath $envB.Backup)) 'sentinela: nenhum backup no HOME da env'
$envAExternal = Invoke-HermesCliJson -HomeDir $envA.Home -Key 'skills.external_dirs' -Exe $hermesExe
Assert-True (@($envAExternal.Value) -ccontains $envA.Distribution) 'sentinela: HOME explicito recebeu a distribuicao'

$envHomeRun = $null
$env:HERMES_HOME = $envB.Home
try {
    $envHomeRun = Invoke-HermesInstall -TestEnv $envB -OmitHome
} finally {
    if ($null -ne $hermesHomeEnv) { $env:HERMES_HOME = $hermesHomeEnv } else { Remove-Item Env:HERMES_HOME -ErrorAction SilentlyContinue }
}
Assert-Equal 0 $envHomeRun.ExitCode 'default por env: execucao sem -HermesHome termina bem'
Assert-TextContains $envHomeRun.Output 'Mudancas:' 'default por env: configurou o HOME da env'
$envBExternal = Invoke-HermesCliJson -HomeDir $envB.Home -Key 'skills.external_dirs' -Exe $hermesExe
Assert-True (@($envBExternal.Value) -ccontains $envB.Distribution) 'default por env: distribuicao vira a origem'

Write-Host '== origem: repositorio removido de external_dirs e do trust =='

# Seed com o contrato antigo: repo como origem de skills e como projeto confiado.
$seededConfig = @"
# Seed: repositorio como origem de skills e confiado (contrato antigo).
model:
  provider: commandcode

skills:
  external_dirs: ['$repoSkills', 'D:\shared\skills']
  trusted_project_dirs: ['$repo']
"@
$envD = New-HermesHome -Name 'hermes-origin' -ConfigText $seededConfig
$runOrigin = Invoke-HermesInstall -TestEnv $envD
Assert-Equal 0 $runOrigin.ExitCode 'origem: execucao termina bem'
Assert-TextContains $runOrigin.Output 'Validacao OK' 'origem: validacao sem problemas'
Assert-TextContains $runOrigin.Output 'skills.external_dirs -= ' 'origem: relata a remocao da entrada do repositorio'
Assert-TextContains $runOrigin.Output 'skills untrust' 'origem: relata o untrust do repositorio'
$originExternal = Invoke-HermesCliJson -HomeDir $envD.Home -Key 'skills.external_dirs' -Exe $hermesExe
Assert-True (@($originExternal.Value) -ccontains 'D:\shared\skills') 'origem: entrada nao relacionada preservada'
Assert-True (@($originExternal.Value) -ccontains $envD.Distribution) 'origem: distribuicao adicionada'
Assert-True (-not ($originExternal.Output.Contains($repoSkills))) 'origem: entrada do repositorio removida de external_dirs'
$originTrusted = Invoke-HermesCliJson -HomeDir $envD.Home -Key 'skills.trusted_project_dirs' -Exe $hermesExe
Assert-True ($originTrusted.ExitCode -ne 0 -or -not ($originTrusted.Output.Contains($repo))) 'origem: repositorio removido do trust'
$originAfter = Get-Sha -Path (Join-Path $envD.Home 'config.yaml')
$runOrigin2 = Invoke-HermesInstall -TestEnv $envD
Assert-Equal 0 $runOrigin2.ExitCode 'origem: segunda execucao termina bem'
Assert-TextContains $runOrigin2.Output 'Nada a fazer' 'origem: segunda execucao nao reescreve'
Assert-Equal $originAfter (Get-Sha -Path (Join-Path $envD.Home 'config.yaml')) 'origem: config byte-identico na idempotencia'

Write-Host '== -SkipTrust: confianca do repositorio nao e removida =='

$envS = New-HermesHome -Name 'hermes-skiptrust' -ConfigText $seededConfig
$runSkipTrust = Invoke-HermesInstall -TestEnv $envS -ExtraArgs @('-SkipTrust')
Assert-Equal 0 $runSkipTrust.ExitCode 'skipTrust: execucao termina bem'
Assert-TextContains $runSkipTrust.Output 'trust do repositorio nao harmonizado (-SkipTrust)' 'skipTrust: declarado como nao harmonizado'
$skipTrustExternal = Invoke-HermesCliJson -HomeDir $envS.Home -Key 'skills.external_dirs' -Exe $hermesExe
Assert-True (@($skipTrustExternal.Value) -ccontains $envS.Distribution) 'skipTrust: external_dirs ainda e harmonizado'
Assert-True (-not ($skipTrustExternal.Output.Contains($repoSkills))) 'skipTrust: repo fora de external_dirs'
$skipTrustTrusted = Invoke-HermesCliJson -HomeDir $envS.Home -Key 'skills.trusted_project_dirs' -Exe $hermesExe
Assert-True ($skipTrustTrusted.ExitCode -eq 0 -and @($skipTrustTrusted.Value) -ccontains $repo) 'skipTrust: confianca do repo preservada'

Write-Host '== regressao: caminho com acento e espaco sobrevive a duas execucoes byte a byte =='

$accentFixtureText = Read-Utf8 -Path $accentFixturePath
Assert-TextContains $accentFixtureText $accentedEntry 'acento: fixture tem o caminho acentuado'
$envE = New-HermesHome -Name 'hermes-accent' -ConfigText $accentFixtureText
$accentRun1 = Invoke-HermesInstall -TestEnv $envE
Assert-Equal 0 $accentRun1.ExitCode 'acento: primeira execucao termina bem'
Assert-TextContains $accentRun1.Output 'skills.external_dirs += ' 'acento: primeira execucao regrava a lista (com o caminho acentuado)'
$accentAfter1 = Get-Sha -Path (Join-Path $envE.Home 'config.yaml')
$accentText1 = Read-Utf8 -Path (Join-Path $envE.Home 'config.yaml')
Assert-TextContains $accentText1 $accentedEntry 'acento: caminho acentuado intacto apos a regravacao'
Assert-True (-not ($accentText1.Contains('\xE7'))) 'acento: sem escape YAML cru (\xE7) no config'
Assert-True (-not ($accentText1.Contains($boxDrawing))) 'acento: sem mojibake do codepage OEM no config'
$accentExternal = Invoke-HermesCliJson -HomeDir $envE.Home -Key 'skills.external_dirs' -Exe $hermesExe
Assert-True (@($accentExternal.Value) -ccontains $accentedEntry) 'acento: leitura oficial devolve o caminho intacto'
Assert-True (@($accentExternal.Value) -ccontains $envE.Distribution) 'acento: distribuicao presente na lista'
$accentRun2 = Invoke-HermesInstall -TestEnv $envE
Assert-Equal 0 $accentRun2.ExitCode 'acento: segunda execucao termina bem'
Assert-TextContains $accentRun2.Output 'Nada a fazer' 'acento: segunda execucao nao reescreve'
Assert-Equal $accentAfter1 (Get-Sha -Path (Join-Path $envE.Home 'config.yaml')) 'acento: config byte-identico entre as duas execucoes'
Assert-Equal 1 @(Get-ChildItem -LiteralPath $envE.Backup -Directory -ErrorAction SilentlyContinue).Count 'acento: um unico backup (so a primeira execucao escreveu)'
Assert-TextContains (Read-Utf8 -Path (Join-Path $envE.Home 'config.yaml')) $accentedEntry 'acento: caminho intacto tambem apos a segunda execucao'

Write-Host '== criacao: skills.external_dirs ausente vira a distribuicao =='

$createConfig = @"
# Seed: sem a chave skills.external_dirs (caso de criacao).
model:
  provider: commandcode
"@
$envF = New-HermesHome -Name 'hermes-create' -ConfigText $createConfig
$runCreate = Invoke-HermesInstall -TestEnv $envF
Assert-Equal 0 $runCreate.ExitCode 'criacao: execucao termina bem'
Assert-TextContains $runCreate.Output 'skills.external_dirs += ' 'criacao: relata a criacao da lista'
$createdExternal = Invoke-HermesCliJson -HomeDir $envF.Home -Key 'skills.external_dirs' -Exe $hermesExe
Assert-Equal 0 $createdExternal.ExitCode 'criacao: chave passou a existir'
Assert-Equal 1 @($createdExternal.Value).Count 'criacao: lista tem exatamente a distribuicao'
Assert-True (@($createdExternal.Value) -ccontains $envF.Distribution) 'criacao: distribuicao presente'
Assert-True (-not ($createdExternal.Output.Contains($repo))) 'criacao: repo ausente'
$createdAfter = Get-Sha -Path (Join-Path $envF.Home 'config.yaml')
$runCreate2 = Invoke-HermesInstall -TestEnv $envF
Assert-Equal 0 $runCreate2.ExitCode 'criacao: segunda execucao termina bem'
Assert-TextContains $runCreate2.Output 'Nada a fazer' 'criacao: segunda execucao nao reescreve'
Assert-Equal $createdAfter (Get-Sha -Path (Join-Path $envF.Home 'config.yaml')) 'criacao: config byte-identico'

Write-Host '== switches de escopo: -SkipTrust -SkipMcp -SkipWriteApproval =='

$envC = New-HermesHome -Name 'hermes-skips'
$runSkips = Invoke-HermesInstall -TestEnv $envC -ExtraArgs @('-SkipTrust', '-SkipMcp', '-SkipWriteApproval')
Assert-Equal 0 $runSkips.ExitCode 'switches: execucao termina bem'
Assert-TextContains $runSkips.Output 'nao verificados (-SkipMcp)' 'switches: MCP declarado como nao verificado'
$skipExternal = Invoke-HermesCliJson -HomeDir $envC.Home -Key 'skills.external_dirs' -Exe $hermesExe
Assert-True (@($skipExternal.Value) -ccontains $envC.Distribution) 'switches: external_dirs aplicado'
$skipApproval = Invoke-HermesCliValue -HomeDir $envC.Home -Key 'skills.write_approval' -Exe $hermesExe
Assert-True ($skipApproval.ExitCode -ne 0 -or $skipApproval.Output -notmatch '(?i)^true$') 'switches: write_approval nao ligado'
$skipTrusted = Invoke-HermesCliValue -HomeDir $envC.Home -Key 'skills.trusted_project_dirs' -Exe $hermesExe
Assert-True ($skipTrusted.ExitCode -ne 0 -or -not $skipTrusted.Output.Contains($repo)) 'switches: trust nao aplicado'
$skipMcp = Invoke-HermesCliValue -HomeDir $envC.Home -Key 'mcp_servers.codegraph.command' -Exe $hermesExe
Assert-True ($skipMcp.ExitCode -ne 0) 'switches: MCP nao configurado'

Write-Host '== escopo: HOME real, distribuicao real e repositorio intocados =='

if ($realConfigPath) {
    $runScope = Invoke-HermesInstall -TestEnv (New-HermesHome -Name 'hermes-scope')
    Assert-Equal 0 $runScope.ExitCode 'escopo: execucao adicional termina bem'
    Assert-Equal $realOriginalSha (Get-Sha -Path $realConfigPath) 'escopo: config.yaml do HOME real intacto desde o inicio da suite'
} else {
    Write-Host '  SKIP  HERMES_HOME real desconhecido; checagem do HOME real nao executada'
}
if ($realDistributionPath) {
    Assert-Equal $realDistributionBefore (Get-TreeFingerprintHash -Path $realDistributionPath) 'escopo: distribuicao real de skills intacta desde o inicio da suite'
} else {
    Write-Host '  SKIP  distribuicao real desconhecida; checagem da distribuicao nao executada'
}
if ($realBackupsDir) {
    Assert-Equal $realBackupsBefore @(Get-ChildItem -LiteralPath $realBackupsDir -File -ErrorAction SilentlyContinue).Count 'escopo: nenhum backup interno novo do HOME real'
}
Assert-True (-not (Test-Path -LiteralPath (Join-Path $repo '.hermes'))) 'escopo: nenhum diretorio .hermes criado no repositorio'

Complete-Tests -Suite 'hermes-install'
