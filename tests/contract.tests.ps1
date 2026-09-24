#Requires -Version 5.1
# Regressao deterministica do contrato: a regra de permissao no-write vive em
# SKILL.md (fonte principal) e o BUG.INV a referencia sem duplicar.
. "$PSScriptRoot\Common.ps1"

$repo = Split-Path -Parent $PSScriptRoot
$skillPath = Join-Path $repo '.agents\skills\workflows\SKILL.md'
$modesPath = Join-Path $repo '.agents\skills\workflows\references\modes.md'

$skill = Get-Content -LiteralPath $skillPath -Raw -Encoding UTF8
$modes = Get-Content -LiteralPath $modesPath -Raw -Encoding UTF8

Write-Host '== bug_inv_temp_environment_permission_consistency =='

Assert-TextContains $skill 'No-write rows never change product files, the Git state, real user data, or' 'SKILL.md: regra principal define no-write sem tocar produto/Git/dados/estado'
Assert-TextContains $skill 'The mode permission binds the main agent and every' 'SKILL.md: permissao vale para agente principal e subagentes'
Assert-TextContains $skill 'two explicit exceptions exist: the pre-authorized CodeGraph' 'SKILL.md: excecao 1 (preparacao CodeGraph)'
Assert-TextContains $skill 'only in `BUG.INV`, disposable temporary' 'SKILL.md: excecao 2 (BUG.INV em ambiente temporario descartavel)'
Assert-TextContains $skill 'never authorizes editing' 'SKILL.md: excecao nao autoriza edicao de codigo'
Assert-TextContains $skill 'staging, committing, or destructive use of real data' 'SKILL.md: excecao nao autoriza staging/commit/dado real destrutivo'
Assert-True (-not $skill.Contains('only the pre-authorized CodeGraph preparation exception applies')) 'SKILL.md: frase ambigua antiga removida'

Assert-TextContains $modes 'Per the permission rule in' 'modes.md BUG.INV: referencia a fonte principal'
Assert-TextContains $modes 'temporary state only, never product files, Git' 'modes.md BUG.INV: excecao restrita descrita em uma linha'
Assert-True (-not $modes.Contains('two explicit exceptions exist')) 'modes.md: regra principal nao duplicada'
Assert-True ($modes.Contains('A fix later goes through `BUG.FIX` or `DEBUG`')) 'modes.md BUG.INV: saida e proxima acao preservadas'

Complete-Tests -Suite 'contract'
