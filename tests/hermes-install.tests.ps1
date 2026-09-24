#Requires -Version 5.1
# Suite do helper scripts\install-hermes.ps1: idempotencia, preservacao do config.yaml
# (comentarios, chaves nao relacionadas, entradas existentes), backup verificado por
# origem, sentinela por variavel de ambiente e recusa de HOME incompleto. Tudo em
# raizes temporarias: o HOME real do Hermes nunca e tocado.
. "$PSScriptRoot\Common.ps1"

$repo          = Split-Path -Parent $PSScriptRoot
$helperPath    = Join-Path $repo 'scripts\install-hermes.ps1'
$fixturePath   = Join-Path $repo 'tests\fixtures\hermes\config.yaml'
$powerShellExe = Join-Path $PSHOME 'powershell.exe'
$hermesHomeEnv = $env:HERMES_HOME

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

function New-HermesHome {
    param([string]$Name = 'hermes-home', [string]$ConfigText = '')
    $root = New-TempRoot -Name $Name
    $homeDir = Join-Path $root 'home'
    New-Item -ItemType Directory -Force -Path $homeDir | Out-Null
    if (-not $ConfigText) { $ConfigText = Read-Utf8 -Path $fixturePath }
    Write-Utf8 -Path (Join-Path $homeDir 'config.yaml') -Text $ConfigText
    return [pscustomobject]@{ Root = $root; Home = $homeDir; Backup = (Join-Path $root 'backup') }
}

function Get-HermesExe {
    $command = Get-Command hermes -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $command) { return $null }
    if ($command.Path) { return $command.Path }
    return $command.Source
}

function Invoke-HermesCliValue {
    param([Parameter(Mandatory)][string]$HomeDir, [Parameter(Mandatory)][string]$Key, [Parameter(Mandatory)][string]$Exe)
    $previous = $env:HERMES_HOME
    $env:HERMES_HOME = $HomeDir
    try {
        $output = & $Exe config get $Key 2>&1 | Out-String
        $code = $LASTEXITCODE
    } finally {
        if ($null -ne $previous) { $env:HERMES_HOME = $previous } else { Remove-Item Env:HERMES_HOME -ErrorAction SilentlyContinue }
    }
    return [pscustomobject]@{ Output = ($output -replace "`r`n", "`n").Trim(); ExitCode = $code }
}

function Invoke-HermesInstall {
    param([Parameter(Mandatory)][pscustomobject]$TestEnv, [string[]]$ExtraArgs = @(), [switch]$OmitHome)
    $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $helperPath)
    if (-not $OmitHome) { $arguments += @('-HermesHome', $TestEnv.Home) }
    $arguments += @('-BackupRoot', $TestEnv.Backup, '-RepoRoot', $repo)
    $arguments += $ExtraArgs
    $output = & $powerShellExe @arguments 2>&1 | Out-String
    return @{ Output = $output; ExitCode = $LASTEXITCODE }
}

function Assert-ConfigLine {
    param([Parameter(Mandatory)][string]$ConfigText, [Parameter(Mandatory)][string]$Line, [string]$Message)
    if (-not $Message) { $Message = "config preserva: $Line" }
    Assert-True ($ConfigText.Contains($Line)) $Message
}

$hermesExe = Get-HermesExe
if (-not $hermesExe) {
    Write-Host '  SKIP  CLI `hermes` nao encontrada no PATH; suite do helper nao pode rodar'
    Complete-Tests -Suite 'hermes-install'
}

Write-Host '== preflight: config.yaml ausente falha antes de escrever =='

$emptyHome = New-TempRoot -Name 'hermes-empty'
$emptyEnv = [pscustomobject]@{ Root = $emptyHome; Home = $emptyHome; Backup = (Join-Path $emptyHome 'backup') }
$emptyRun = Invoke-HermesInstall -TestEnv $emptyEnv
Assert-True ($emptyRun.ExitCode -ne 0) 'preflight: exit code diferente de 0 sem config.yaml'
Assert-TextContains $emptyRun.Output 'config.yaml do Hermes ausente' 'preflight: mensagem clara sobre o config.yaml ausente'
Assert-True (-not (Test-Path -LiteralPath (Join-Path $emptyHome 'backup'))) 'preflight: nenhum backup criado sem escrita'

Write-Host '== preflight: sobreposicao de raizes falha antes de escrever =='

$overlapHome = New-HermesHome -Name 'hermes-overlap'
$overlapBefore = Get-Sha -Path (Join-Path $overlapHome.Home 'config.yaml')
$overlapEnv = [pscustomobject]@{ Root = $overlapHome.Root; Home = $overlapHome.Home; Backup = (Join-Path $repo 'tmp-backups') }
$overlapRun = Invoke-HermesInstall -TestEnv $overlapEnv
Assert-True ($overlapRun.ExitCode -ne 0) 'preflight: BackupRoot dentro do repo falha'
Assert-TextContains $overlapRun.Output 'BackupRoot nao pode ser igual a nem estar dentro de RepoRoot' 'preflight: erro claro na sobreposicao'
Assert-True (-not (Test-Path -LiteralPath (Join-Path $repo 'tmp-backups'))) 'preflight: nenhum diretorio de backup criado no repo'
Assert-Equal $overlapBefore (Get-Sha -Path (Join-Path $overlapHome.Home 'config.yaml')) 'preflight: config do home temporario intacto'

Write-Host '== primeira execucao: configura e faz backup verificado =='

$env1 = New-HermesHome -Name 'hermes-install'
$originalBytes = Get-Sha -Path (Join-Path $env1.Home 'config.yaml')
$repoSkills = Join-Path $repo '.agents\skills'
$run1 = Invoke-HermesInstall -TestEnv $env1
Assert-Equal 0 $run1.ExitCode ("primeira execucao: exit code 0 ({0})" -f $run1.Output.Trim().Split("`n")[-1])
Assert-TextContains $run1.Output 'Validacao OK' 'primeira execucao: validacao sem problemas'
Assert-TextContains $run1.Output 'skills.external_dirs' 'primeira execucao: relata external_dirs'
Assert-TextContains $run1.Output 'platform_toolsets.cli' 'primeira execucao: relata o toolset do CLI'
Assert-TextContains $run1.Output 'Backup:' 'primeira execucao: informa o diretorio de backup'

$configText = Read-Utf8 -Path (Join-Path $env1.Home 'config.yaml')
Assert-ConfigLine -ConfigText $configText -Line '# Fixture realista do config.yaml do Hermes' -Message 'preservacao: comentario do topo intacto'
Assert-ConfigLine -ConfigText $configText -Line 'creation_nudge_interval: 15' -Message 'preservacao: valor nao relacionado em skills intacto'
Assert-ConfigLine -ConfigText $configText -Line 'provider: commandcode' -Message 'preservacao: model.provider intacto'
Assert-ConfigLine -ConfigText $configText -Line 'mode: smart' -Message 'preservacao: approvals.mode intacto'
Assert-ConfigLine -ConfigText $configText -Line 'telegram: [hermes-telegram]' -Message 'preservacao: platform_toolsets.telegram intacto'
Assert-ConfigLine -ConfigText $configText -Line 'uvx' -Message 'preservacao: servidor MCP pessoal intacto'

$externalDirs = Invoke-HermesCliValue -HomeDir $env1.Home -Key 'skills.external_dirs' -Exe $hermesExe
Assert-Equal 0 $externalDirs.ExitCode 'external_dirs: chave presente apos a execucao'
Assert-TextContains $externalDirs.Output 'D:\shared\skills' 'external_dirs: entrada existente preservada'
Assert-TextContains $externalDirs.Output $repoSkills 'external_dirs: caminho canonico do repo adicionado'

$writeApproval = Invoke-HermesCliValue -HomeDir $env1.Home -Key 'skills.write_approval' -Exe $hermesExe
Assert-True ($writeApproval.Output -match '(?i)^true$') 'write_approval: ligado'

$trusted = Invoke-HermesCliValue -HomeDir $env1.Home -Key 'skills.trusted_project_dirs' -Exe $hermesExe
Assert-TextContains $trusted.Output $repo 'trust: repositorio confiado'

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
$envAExternal = Invoke-HermesCliValue -HomeDir $envA.Home -Key 'skills.external_dirs' -Exe $hermesExe
Assert-TextContains $envAExternal.Output $repoSkills 'sentinela: HOME explicito recebeu a configuracao'

$envHomeRun = $null
$env:HERMES_HOME = $envB.Home
try {
    $envHomeRun = Invoke-HermesInstall -TestEnv $envB -OmitHome
} finally {
    if ($null -ne $hermesHomeEnv) { $env:HERMES_HOME = $hermesHomeEnv } else { Remove-Item Env:HERMES_HOME -ErrorAction SilentlyContinue }
}
Assert-Equal 0 $envHomeRun.ExitCode 'default por env: execucao sem -HermesHome termina bem'
Assert-TextContains $envHomeRun.Output 'Mudancas:' 'default por env: configurou o HOME da env'
$envBExternal = Invoke-HermesCliValue -HomeDir $envB.Home -Key 'skills.external_dirs' -Exe $hermesExe
Assert-TextContains $envBExternal.Output $repoSkills 'default por env: HERMES_HOME vira o alvo'

Write-Host '== switches de escopo: -SkipTrust -SkipMcp -SkipWriteApproval =='

$envC = New-HermesHome -Name 'hermes-skips'
$runSkips = Invoke-HermesInstall -TestEnv $envC -ExtraArgs @('-SkipTrust', '-SkipMcp', '-SkipWriteApproval')
Assert-Equal 0 $runSkips.ExitCode 'switches: execucao termina bem'
Assert-TextContains $runSkips.Output 'nao verificados (-SkipMcp)' 'switches: MCP declarado como nao verificado'
$skipExternal = Invoke-HermesCliValue -HomeDir $envC.Home -Key 'skills.external_dirs' -Exe $hermesExe
Assert-TextContains $skipExternal.Output $repoSkills 'switches: external_dirs aplicado'
$skipApproval = Invoke-HermesCliValue -HomeDir $envC.Home -Key 'skills.write_approval' -Exe $hermesExe
Assert-True ($skipApproval.ExitCode -ne 0 -or $skipApproval.Output -notmatch '(?i)^true$') 'switches: write_approval nao ligado'
$skipTrusted = Invoke-HermesCliValue -HomeDir $envC.Home -Key 'skills.trusted_project_dirs' -Exe $hermesExe
Assert-True ($skipTrusted.ExitCode -ne 0 -or -not $skipTrusted.Output.Contains($repo)) 'switches: trust nao aplicado'
$skipMcp = Invoke-HermesCliValue -HomeDir $envC.Home -Key 'mcp_servers.codegraph.command' -Exe $hermesExe
Assert-True ($skipMcp.ExitCode -ne 0) 'switches: MCP nao configurado'

Write-Host '== escopo: HOME real e repositorio intocados =='

if ($realConfigPath) {
    $runScope = Invoke-HermesInstall -TestEnv (New-HermesHome -Name 'hermes-scope')
    Assert-Equal 0 $runScope.ExitCode 'escopo: execucao adicional termina bem'
    Assert-Equal $realOriginalSha (Get-Sha -Path $realConfigPath) 'escopo: config.yaml do HOME real intacto desde o inicio da suite'
} else {
    Write-Host '  SKIP  HERMES_HOME real desconhecido; checagem do HOME real nao executada'
}
if ($realBackupsDir) {
    Assert-Equal $realBackupsBefore @(Get-ChildItem -LiteralPath $realBackupsDir -File -ErrorAction SilentlyContinue).Count 'escopo: nenhum backup interno novo do HOME real'
}
Assert-True (-not (Test-Path -LiteralPath (Join-Path $repo '.hermes'))) 'escopo: nenhum diretorio .hermes criado no repositorio'

Complete-Tests -Suite 'hermes-install'
