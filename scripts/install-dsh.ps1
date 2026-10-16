#Requires -Version 5.1
<#
.SYNOPSIS
  Instala e sincroniza o Workflows no DeepSeek Harness (DSH) com backup verificado.
.DESCRIPTION
  Idempotente, seguro e parametrizavel. Sincroniza as skills workflows, codegraph e
  evidence-first em <SkillsRoot> e <DshRoot>\skills, atualiza o bloco gerenciado em
  <DshRoot>\AGENTS.md e configura o perfil dedicado <DshRoot>\profiles\<ProfileName>
  (e o cordis.patch.yml do perfil desktop quando presente e nao pulado) com o cliente
  MCP oficial (@deepseek-ai/dsh-mcp-client para codegraph) e o plugin workflows-guard.
  Nunca le, copia, faz backup ou modifica credenciais (.credentials.yaml, tokens, secrets).
#>
[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string]$DshRoot,
    [string]$SkillsRoot,
    [string]$BackupRoot,
    [string]$ProfileName = 'workflows',
    [string]$LedgerFile,
    [switch]$SkipDesktopPatch,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
if (-not $DshRoot) { $DshRoot = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' } }
if (-not $SkillsRoot) { $SkillsRoot = Join-Path $HOME '.agents\skills' }
if (-not $BackupRoot) { $BackupRoot = Join-Path $HOME '.workflows-backups' }
if ([string]::IsNullOrWhiteSpace($ProfileName)) { $ProfileName = 'workflows' }

$newSkills      = @('workflows', 'codegraph', 'evidence-first')
$workflowsBegin = '<!-- WORKFLOWS_START -->'
$workflowsEnd   = '<!-- WORKFLOWS_END -->'
$dshBegin       = '# BEGIN WORKFLOWS-DSH'
$dshEnd         = '# END WORKFLOWS-DSH'
$script:changes    = [System.Collections.Generic.List[string]]::new()
$script:problems   = [System.Collections.Generic.List[string]]::new()
$script:backupDir  = $null
$script:usedBackup = $false

function Add-Change { param([string]$Message) $script:changes.Add($Message) }
function Add-Problem { param([string]$Message) $script:problems.Add($Message) }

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
    $prefix = if ($r.EndsWith('\')) { $r } else { $r + '\' }
    return $p.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
}

function Test-PathOverlap {
    param([string]$PathA, [string]$PathB)
    return ((Test-PathInside -Path $PathA -Root $PathB) -or (Test-PathInside -Path $PathB -Root $PathA))
}

function Test-CredentialPath {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { return $false }
    $leaf = Split-Path -Leaf $Path
    return ($leaf -match '(?i)^(\.credentials\.ya?ml|\.anonymous-user-id|.*credential.*|.*secret.*|.*token.*)$')
}

function Assert-SafePath {
    param([string]$Path)
    if (Test-CredentialPath -Path $Path) { throw "Acesso proibido a arquivo sensivel/credencial: $Path" }
}

function Get-NewLine {
    param([string]$Text)
    if ($Text -match "`r`n") { return "`r`n" }
    return "`n"
}

function Read-Text {
    param([string]$Path)
    Assert-SafePath -Path $Path
    $strict = New-Object System.Text.UTF8Encoding($false, $true)
    try { return $strict.GetString([IO.File]::ReadAllBytes($Path)) }
    catch { throw "Arquivo nao e UTF-8 valido: $Path" }
}

function Save-Text {
    param([string]$Path, [string]$Text)
    Assert-SafePath -Path $Path
    $parent = Split-Path -Parent $Path
    if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

function Test-TreeEqual {
    param([string]$Source, [string]$Target)
    if (-not (Test-Path -LiteralPath $Source -PathType Container) -or -not (Test-Path -LiteralPath $Target -PathType Container)) { return $false }
    $srcBase = (Resolve-Path -LiteralPath $Source).ProviderPath.TrimEnd('\')
    $dstBase = (Resolve-Path -LiteralPath $Target).ProviderPath.TrimEnd('\')
    $srcFiles = @(Get-ChildItem -LiteralPath $Source -Recurse -File -Force)
    $dstFiles = @(Get-ChildItem -LiteralPath $Target -Recurse -File -Force)
    if ($srcFiles.Count -ne $dstFiles.Count) { return $false }
    foreach ($file in $srcFiles) {
        $other = Join-Path $dstBase ($file.FullName.Substring($srcBase.Length))
        if (-not (Test-Path -LiteralPath $other -PathType Leaf)) { return $false }
        if ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $other -Algorithm SHA256).Hash) { return $false }
    }
    return $true
}

function Get-BackupRelativePath {
    param([string]$FullPath)
    $roots = @(
        [pscustomobject]@{ Label = 'skills'; Path = (Get-NormalizedFullPath -Path $SkillsRoot) },
        [pscustomobject]@{ Label = 'dsh';    Path = (Get-NormalizedFullPath -Path $DshRoot) }
    )
    foreach ($root in $roots) {
        $prefix = $root.Path + '\'
        if ($FullPath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
            $rel = $FullPath.Substring($prefix.Length)
            if ($rel -notmatch '(^|\\)\.\.(\\|$)') { return (Join-Path $root.Label $rel) }
        }
    }
    throw "Caminho fora das raizes gerenciadas para backup: $FullPath"
}

function Backup-Path {
    param([string]$Path)
    Assert-SafePath -Path $Path
    if (-not (Test-Path -LiteralPath $Path) -or $DryRun) { return }
    if (Test-Path -LiteralPath $Path -PathType Container) {
        foreach ($f in @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force)) { Assert-SafePath -Path $f.FullName }
    }
    if (-not $script:backupDir) {
        $suffix = [guid]::NewGuid().ToString('N').Substring(0, 4)
        $script:backupDir = Join-Path (Get-NormalizedFullPath -Path $BackupRoot) ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + $suffix)
    }
    $target = Join-Path $script:backupDir (Get-BackupRelativePath -FullPath (Get-NormalizedFullPath -Path $Path))
    $parent = Split-Path -Parent $target
    if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    if (Test-Path -LiteralPath $Path -PathType Container) {
        Copy-Item -LiteralPath $Path -Destination $target -Recurse -Force
        if (-not (Test-TreeEqual -Source $Path -Target $target)) { throw "Backup nao pode ser verificado: $Path" }
    } else {
        Copy-Item -LiteralPath $Path -Destination $target -Force
        if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash) {
            throw "Backup nao pode ser verificado: $Path"
        }
    }
    $script:usedBackup = $true
}

function Get-MarkerSpan {
    param([string]$Text, [string]$BeginMarker, [string]$EndMarker)
    $bCount = ([regex]::Matches($Text, [regex]::Escape($BeginMarker))).Count
    $eCount = ([regex]::Matches($Text, [regex]::Escape($EndMarker))).Count
    if ($bCount -eq 0 -and $eCount -eq 0) { return [pscustomobject]@{ Mode = 'Append'; BeginIndex = -1; EndIndex = -1 } }
    if ($bCount -eq 1 -and $eCount -eq 1) {
        $bIdx = $Text.IndexOf($BeginMarker, [StringComparison]::Ordinal)
        $eIdx = $Text.IndexOf($EndMarker, [StringComparison]::Ordinal)
        if ($eIdx -gt $bIdx) { return [pscustomobject]@{ Mode = 'Replace'; BeginIndex = $bIdx; EndIndex = $eIdx + $EndMarker.Length } }
    }
    throw "Marcadores incompletos ou duplicados ($BeginMarker / $EndMarker): BEGIN=$bCount, END=$eCount"
}

function Get-ExpectedAgentsBlock {
    $agents = (Read-Text (Join-Path $RepoRoot 'AGENTS.md') -replace "`r`n", "`n").TrimEnd()
    $prevEA = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
        $commit = (& git -C $RepoRoot rev-parse --short HEAD 2>$null | Out-String).Trim(); $c1 = $LASTEXITCODE
        $date = (& git -C $RepoRoot log -1 --format=%cs 2>$null | Out-String).Trim(); $c2 = $LASTEXITCODE
        if ($c1 -eq 0 -and $c2 -eq 0 -and $commit -and $date) { return ("<!-- workflows version: $commit $date -->`n" + $agents) }
    } catch {} finally { $ErrorActionPreference = $prevEA }
    return $agents
}

function Sync-SkillsAtRoot {
    param([string]$TargetRoot, [string]$Label)
    $normRoot = Get-NormalizedFullPath -Path $TargetRoot
    foreach ($name in $newSkills) {
        $source = Join-Path (Get-NormalizedFullPath -Path $RepoRoot) ".agents\skills\$name"
        $target = Join-Path $normRoot $name
        if (Test-TreeEqual -Source $source -Target $target) { continue }
        if ($DryRun) { Add-Change "[DryRun] ${Label}: sincronizaria skill $name em $target"; continue }
        Backup-Path -Path $target
        if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
        if (-not (Test-Path -LiteralPath $normRoot)) { New-Item -ItemType Directory -Force -Path $normRoot | Out-Null }
        Copy-Item -LiteralPath $source -Destination $target -Recurse -Force
        if (-not (Test-TreeEqual -Source $source -Target $target)) { throw "Copia de skill nao pode ser verificada: $target" }
        Add-Change "${Label}: skill $name sincronizada ($target)"
    }
}

function Update-AgentsFile {
    param([string]$Path, [string]$Block)
    $blockLf = ($Block -replace "`r`n", "`n").TrimEnd()
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        $nl = [Environment]::NewLine
        $content = $workflowsBegin + $nl + ($blockLf -replace "`n", $nl) + $nl + $workflowsEnd + $nl
        if ($DryRun) { Add-Change "[DryRun] AGENTS.md seria criado: $Path"; return }
        Save-Text -Path $Path -Text $content; Add-Change "AGENTS.md criado: $Path"; return
    }
    $original = Read-Text -Path $Path
    $nl = Get-NewLine -Text $original
    $span = Get-MarkerSpan -Text $original -BeginMarker $workflowsBegin -EndMarker $workflowsEnd
    $managed = $workflowsBegin + $nl + ($blockLf -replace "`n", $nl) + $nl + $workflowsEnd
    $new = if ($span.Mode -eq 'Replace') { $original.Substring(0, $span.BeginIndex) + $managed + $original.Substring($span.EndIndex) } else { $original.TrimEnd() + $nl + $nl + $managed + $nl }
    if ($new -ceq $original) { return }
    if ($DryRun) { Add-Change "[DryRun] AGENTS.md seria atualizado: $Path"; return }
    Backup-Path -Path $Path; Save-Text -Path $Path -Text $new; Add-Change "AGENTS.md atualizado: $Path"
}

function Get-ReviewerDenyList {
    # `tools.restrict()` THROWS when the filter names a tool this deployment does not register
    # ("tools.restrict() names unknown global tool ..."), so a guessed name would break EVERY
    # delegation of the reviewer front instead of restricting it. The list carries only names the
    # shipped bundle is verified to register. Measured on the installed runtime, among the
    # write/exec candidates exactly `write`, `edit` and `pwsh` exist; `apply_patch`,
    # `notebook_edit`, `str_replace_editor`, `bash`, `cmd` and `terminal` are absent and are
    # deliberately omitted. `run_code` is never named: `restrict()` reserves it and rejects any
    # filter mentioning it.
    #
    # The DELEGATION tools are also denied, and that is load-bearing, not decoration: measured on
    # the installed runtime, a masked front still saw `subagent`/`subagent_fork`/`workflow`, and a
    # grandchild created through them came back with `write` and `pwsh` RESTORED (the mask is scoped
    # to the child that received it and does not propagate a level). Without denying delegation, the
    # reviewer front could produce a writer one hop below it, which is exactly what "somente-leitura"
    # must forbid. Denying them keeps `read`, `glob`, `grep`, the CodeGraph MCP tool and `web_fetch`.
    return @('write', 'edit', 'pwsh', 'subagent', 'subagent_fork', 'workflow', 'subagent_readonly')
}

function Get-ExpectedCordisBlock {
    param([switch]$PinLedger)
    $pluginPath = ((Join-Path (Get-NormalizedFullPath -Path $DshRoot) 'skills\workflows\scripts\dsh-plugin.mjs') -replace '\\', '/')
    # `ledgerFile` pins the task book; without it the plugin still resolves the active book of
    # the session repo, but a dedicated profile can be bound to one objective explicitly. The pin
    # goes ONLY into the dedicated profile: the desktop profile serves every session, so one
    # task's book there would silently drop scope enforcement in every other repo.
    #
    # The reviewer front gets a SECOND instance of the bundled subagent tool whose `toolFilter.deny`
    # makes it read-only for real:
    #  - `toolFilter` is a config field of the tool INSTANCE, not a call argument: the model can
    #    neither set nor drop it. Verified in the shipped runtime — `applyChildComposition` calls
    #    `childCtx.tools.restrict(composition.toolFilter)` for every child of that instance, and
    #    `request.toolFilter` reaches `composition` on both the one-shot and the continuable paths.
    #  - the mask is scoped: `restrict()` REFUSES a context-global call, so it cannot leak to other
    #    agents (it applies to the children of THAT instance only).
    #  - `read`, `glob`, `grep`, `mcp__codegraph__*` and `web_fetch` stay available — a reviewer must
    #    still read code, search and consult. There is NO `git` or `metric` tool to preserve: this
    #    deployment registers none, and `git` only runs through `pwsh`, which the mask denies. A
    #    reviewer therefore never runs git; it reads the repository and reports.
    #  - the list must cover DELEGATION too, and only name tools that exist: `restrict()` throws on an
    #    unknown name, so adding a name from another deployment would break every delegation instead
    #    of restricting it.
    $deny = Get-ReviewerDenyList
    $lines = @($dshBegin, '- insert:', '    - id: mcp-codegraph', '      name: "@deepseek-ai/dsh-mcp-client"',
        '      config:', '        transport: stdio', '        serverName: codegraph', '        command: codegraph',
        '        args:', '          - serve', '          - --mcp', '- insert:', '    - id: workflows-guard',
        ('      name: "{0}"' -f $pluginPath), '      config:', '        enforced: true')
    if ($PinLedger -and $LedgerFile) { $lines += ('        ledgerFile: "{0}"' -f ($LedgerFile -replace '\\', '/')) }
    $lines += @('- insert:', '    - id: workflows-reviewer', '      name: "@deepseek-ai/dsh-tool-subagent"',
        '      config:', '        provider: spawn', '        toolName: subagent_readonly',
        '        backgroundMode: one-shot', '        toolFilter:', '          deny:')
    foreach ($tool in $deny) { $lines += ('            - {0}' -f $tool) }
    $lines += $dshEnd
    return ($lines -join "`n")
}

function Update-CordisPatchFile {
    param([string]$Path, [string]$SeedText = $null, [switch]$PinLedger)
    $blockLf = Get-ExpectedCordisBlock -PinLedger:$PinLedger
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        $nl = [Environment]::NewLine
        $base = if ($SeedText) { $SeedText } else { "# Your patch layer for this dsh profile, applied after every bundle layer:`n" }
        $span = Get-MarkerSpan -Text $base -BeginMarker $dshBegin -EndMarker $dshEnd
        $managed = ($blockLf -replace "`n", $nl)
        $content = if ($span.Mode -eq 'Replace') { $base.Substring(0, $span.BeginIndex) + $managed + $base.Substring($span.EndIndex) } else { $base.TrimEnd() + $nl + $managed + $nl }
        if ($DryRun) { Add-Change "[DryRun] cordis.patch.yml seria criado: $Path"; return }
        Save-Text -Path $Path -Text $content; Add-Change "cordis.patch.yml criado: $Path"; return
    }
    $original = Read-Text -Path $Path
    $nl = Get-NewLine -Text $original
    $span = Get-MarkerSpan -Text $original -BeginMarker $dshBegin -EndMarker $dshEnd
    $managed = ($blockLf -replace "`n", $nl)
    if ($span.Mode -eq 'Replace') {
        $new = $original.Substring(0, $span.BeginIndex) + $managed + $original.Substring($span.EndIndex)
    } else {
        $trimmed = $original.TrimEnd()
        if ($trimmed -match '(?m)^\s*\[\s*\]\s*$') { $trimmed = ($trimmed -replace '(?m)^\s*\[\s*\]\s*$', '').TrimEnd() }
        $new = if ($trimmed) { $trimmed + $nl + $managed + $nl } else { $managed + $nl }
    }
    if ($new -ceq $original) { return }
    if ($DryRun) { Add-Change "[DryRun] cordis.patch.yml seria atualizado: $Path"; return }
    Backup-Path -Path $Path; Save-Text -Path $Path -Text $new; Add-Change "cordis.patch.yml atualizado: $Path"
}

function Update-DshProfiles {
    $dshNorm = Get-NormalizedFullPath -Path $DshRoot
    $desktopDir = Join-Path $dshNorm 'profiles\desktop'
    $profileDir = Join-Path $dshNorm ("profiles\{0}" -f $ProfileName)
    $defaults = [ordered]@{
        'package.json'        = "{`n  `"name`": `"dsh-profile-$ProfileName`",`n  `"private`": true,`n  `"dependencies`": {},`n  `"dsh`": {`n    `"profile`": {`n      `"bundles`": [`n        `"@deepseek-ai/dsh-base`",`n        `"@deepseek-ai/dsh-web-app`"`n      ]`n    }`n  }`n}`n"
        'cordis.yml'          = "# dsh profile root`n[]`n"
        'pnpm-workspace.yaml' = "packages:`n  - .`n`nnodeLinker: hoisted`nautoInstallPeers: false`n"
    }
    foreach ($file in $defaults.Keys) {
        $target = Join-Path $profileDir $file
        if (Test-Path -LiteralPath $target -PathType Leaf) { continue }
        $deskFile = Join-Path $desktopDir $file
        $content = if (Test-Path -LiteralPath $deskFile -PathType Leaf) { Read-Text -Path $deskFile } else { $defaults[$file] }
        if ($DryRun) { Add-Change "[DryRun] perfil ${ProfileName}: criaria $target"; continue }
        Save-Text -Path $target -Text $content; Add-Change "perfil ${ProfileName}: criado $target"
    }
    $desktopPatch = Join-Path $desktopDir 'cordis.patch.yml'
    $seedPatch = if (Test-Path -LiteralPath $desktopPatch -PathType Leaf) { Read-Text -Path $desktopPatch } else { $null }
    Update-CordisPatchFile -Path (Join-Path $profileDir 'cordis.patch.yml') -SeedText $seedPatch -PinLedger:([bool]$LedgerFile)
    if (-not $SkipDesktopPatch -and (Test-Path -LiteralPath $desktopPatch -PathType Leaf) -and ($ProfileName -ne 'desktop')) {
        # Never pin a single task's book into the shared desktop profile.
        Update-CordisPatchFile -Path $desktopPatch -PinLedger:$false
    }
}

function Assert-Preflight {
    if (-not (Test-Path -LiteralPath $RepoRoot -PathType Container)) { throw "RepoRoot inexistente: $RepoRoot" }
    foreach ($root in @($RepoRoot, $DshRoot, $SkillsRoot, $BackupRoot)) {
        if ([string]::IsNullOrWhiteSpace($root) -or -not [IO.Path]::IsPathRooted($root)) { throw "Raiz invalida ou nao absoluta: $root" }
    }
    if ($ProfileName -notmatch '^[A-Za-z0-9._-]+$') { throw "ProfileName invalido: $ProfileName" }
    if ($LedgerFile -and -not [IO.Path]::IsPathRooted($LedgerFile)) { throw "LedgerFile precisa ser caminho absoluto: $LedgerFile" }
    # A pinned book that does not exist would make the profile refuse every write and shell call in
    # executor modes; that is a silent trap at install time, so it fails here instead.
    if ($LedgerFile -and -not (Test-Path -LiteralPath $LedgerFile -PathType Leaf)) { throw "LedgerFile inexistente: $LedgerFile" }
    if (Test-PathOverlap -PathA $SkillsRoot -PathB $RepoRoot) { throw "SkillsRoot e RepoRoot nao podem ser iguais nem estar um dentro do outro: $SkillsRoot / $RepoRoot" }
    if (Test-PathOverlap -PathA $DshRoot -PathB $RepoRoot) { throw "DshRoot e RepoRoot nao podem ser iguais nem estar um dentro do outro: $DshRoot / $RepoRoot" }
    if (Test-PathOverlap -PathA $SkillsRoot -PathB $DshRoot) { throw "SkillsRoot e DshRoot nao podem ser iguais nem estar um dentro do outro: $SkillsRoot / $DshRoot" }
    foreach ($protected in @($RepoRoot, $SkillsRoot, $DshRoot)) {
        if (Test-PathOverlap -PathA $BackupRoot -PathB $protected) { throw "BackupRoot nao pode ser igual a nem estar dentro de $protected : $BackupRoot" }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot 'AGENTS.md') -PathType Leaf)) { throw "AGENTS.md ausente no repositorio: $RepoRoot" }
    foreach ($name in $newSkills) {
        $skillMd = Join-Path $RepoRoot ".agents\skills\$name\SKILL.md"
        if (-not (Test-Path -LiteralPath $skillMd -PathType Leaf)) { throw "Skill ausente no repositorio: $skillMd" }
    }
}

function Write-Validation {
    if ($DryRun) { return }
    foreach ($root in @($SkillsRoot, (Join-Path $DshRoot 'skills'))) {
        foreach ($name in $newSkills) {
            if (-not (Test-Path -LiteralPath (Join-Path $root "$name\SKILL.md") -PathType Leaf)) { Add-Problem "Skill ausente: $root\$name" }
        }
    }
    $agentsPath = Join-Path $DshRoot 'AGENTS.md'
    if (-not (Test-Path -LiteralPath $agentsPath -PathType Leaf)) { Add-Problem "AGENTS.md ausente em DSH: $agentsPath" }
    else {
        try {
            if ((Get-MarkerSpan -Text (Read-Text -Path $agentsPath) -BeginMarker $workflowsBegin -EndMarker $workflowsEnd).Mode -ne 'Replace') { Add-Problem "Bloco workflows ausente em: $agentsPath" }
        } catch { Add-Problem $_.Exception.Message }
    }
    $patchPaths = @((Join-Path $DshRoot "profiles\$ProfileName\cordis.patch.yml"))
    $deskPatch = Join-Path $DshRoot 'profiles\desktop\cordis.patch.yml'
    if (-not $SkipDesktopPatch -and (Test-Path -LiteralPath $deskPatch -PathType Leaf)) { $patchPaths += $deskPatch }
    foreach ($pp in $patchPaths) {
        if (-not (Test-Path -LiteralPath $pp -PathType Leaf)) { Add-Problem "cordis.patch.yml ausente: $pp"; continue }
        $txt = Read-Text -Path $pp
        try {
            if ((Get-MarkerSpan -Text $txt -BeginMarker $dshBegin -EndMarker $dshEnd).Mode -ne 'Replace') { Add-Problem "Bloco WORKFLOWS-DSH ausente: $pp" }
        } catch { Add-Problem $_.Exception.Message }
        if ($txt -notmatch 'mcp-codegraph' -or $txt -notmatch 'workflows-guard') { Add-Problem "Entradas mcp-codegraph/workflows-guard ausentes em: $pp" }
    }
    if ($script:backupDir -and (Test-Path -LiteralPath $script:backupDir)) {
        foreach ($f in @(Get-ChildItem -LiteralPath $script:backupDir -Recurse -File -Force)) {
            if (Test-CredentialPath -Path $f.FullName) { Add-Problem "Arquivo sensivel detectado no backup: $($f.FullName)" }
        }
    }
}

function Invoke-DshInstall {
    Assert-Preflight
    Sync-SkillsAtRoot -TargetRoot $SkillsRoot -Label 'skills'
    Sync-SkillsAtRoot -TargetRoot (Join-Path $DshRoot 'skills') -Label 'dsh-skills'
    Update-AgentsFile -Path (Join-Path $DshRoot 'AGENTS.md') -Block (Get-ExpectedAgentsBlock)
    Update-DshProfiles
    Write-Validation
    if ($script:changes.Count -eq 0) { Write-Host "Nada a fazer; DSH ja sincronizado." }
    else { foreach ($c in $script:changes) { Write-Host ("  - {0}" -f $c) } }
    if ($script:usedBackup) { Write-Host ("Backup: {0}" -f $script:backupDir) }
    if ($script:problems.Count -gt 0) {
        foreach ($p in $script:problems) { Write-Host ("  ! {0}" -f $p) }
        exit 1
    }
}

if ($MyInvocation.InvocationName -ne '.') { Invoke-DshInstall }
