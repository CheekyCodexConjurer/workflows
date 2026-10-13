#Requires -Version 5.1
param([string]$RepoRoot = (Split-Path -Parent $PSScriptRoot), [string]$SkillRoot)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Common.ps1')
if (-not $SkillRoot) { $SkillRoot = Join-Path $RepoRoot '.agents\skills\workflows' }
$skill = Get-Content -LiteralPath (Join-Path $SkillRoot 'SKILL.md') -Raw -Encoding UTF8
$lines = @($skill.TrimEnd() -split '\r?\n')
Assert-True ($lines.Count -le 120) 'Nucleo tem no maximo 120 linhas'
$rules = @([regex]::Matches($skill, '(?m)^\d+\. '))
Assert-True ($rules.Count -le 10 -and $rules.Count -gt 0) 'No maximo dez regras inviolaveis'
$expected = [ordered]@{
    'RESEARCH.DEEP'='no-write'; 'DELIVER'='write'; 'REVIEW'='no-write'
    'COMMIT'='git-only'; 'BUG.INV'='no-write'; 'BUG.FIX'='write'
    'DEBUG'='write'; 'AUDIT.FIX'='write'; 'BRAIN'='no-write'
}
$rows = @([regex]::Matches($skill, '(?m)^\| ([A-Z.]+) \| (no-write|write|git-only) \| (.+) \|$'))
Assert-Equal $expected.Count $rows.Count 'Exatamente nove modos; nenhum alias ou modo novo'
foreach ($row in $rows) {
    $mode = $row.Groups[1].Value
    Assert-True ($expected.Contains($mode)) ("Modo conhecido: $mode")
    Assert-Equal $expected[$mode] $row.Groups[2].Value ("Permissao preservada: $mode")
    Assert-True ($row.Groups[3].Value.Trim().Length -gt 10) ("Gate declarado: $mode")
}
$references = @([regex]::Matches($skill, '(?m)^- `([a-z-]+\.md)`:'))
Assert-True ($references.Count -ge 11) 'Referencias roteadas sob demanda'
foreach ($reference in $references) {
    Assert-FileExists (Join-Path $SkillRoot ('references\' + $reference.Groups[1].Value))
}
$total = $lines.Count
foreach ($file in Get-ChildItem -LiteralPath (Join-Path $SkillRoot 'references') -File -Filter '*.md') {
    $total += @(Get-Content -LiteralPath $file.FullName -Encoding UTF8).Count
}
Assert-True ($total -lt 1312) ("Texto total menor que baseline real 1312: $total")
foreach ($script in @('wf-ledger.mjs','wf-gate.mjs','wf-watch.mjs','wf-guard.mjs','wf-handoff.mjs','wf.ps1','wf')) {
    Assert-FileExists (Join-Path $SkillRoot ('scripts\' + $script))
}
# These are structural contract checks, not behavioral proof. Node tests execute
# real state changes/refusals; the DeepSeek A/B tests model decisions separately.
Write-Host ("workflows: nucleo {0} linhas; texto total {1}" -f $lines.Count,$total)
Complete-Tests -Suite 'contract-v2'
