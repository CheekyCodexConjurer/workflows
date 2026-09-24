#Requires -Version 5.1
# Regressao deterministica do contrato: a regra de permissao no-write vive em
# SKILL.md (fonte principal) e o BUG.INV a referencia sem duplicar; o modo BRAIN
# (permanencia consultiva, precedencia, carve-out CodeGraph) e o mapeamento do
# numpad ficam fixados aqui.
. "$PSScriptRoot\Common.ps1"

$repo = Split-Path -Parent $PSScriptRoot
$skillPath = Join-Path $repo '.agents\skills\workflows\SKILL.md'
$modesPath = Join-Path $repo '.agents\skills\workflows\references\modes.md'
$brainPath = Join-Path $repo '.agents\skills\workflows\references\brain.md'
$codegraphPath = Join-Path $repo '.agents\skills\codegraph\SKILL.md'
$ahkPath = Join-Path $repo 'ahk\workflows_prompt_pad.ahk'

$skill = Get-Content -LiteralPath $skillPath -Raw -Encoding UTF8
$modes = Get-Content -LiteralPath $modesPath -Raw -Encoding UTF8

Write-Host '== bug_inv_temp_environment_permission_consistency =='

Assert-TextContains $skill 'No-write rows never change product files, the Git state, real user data, or' 'SKILL.md: regra principal define no-write sem tocar produto/Git/dados/estado'
Assert-TextContains $skill 'The mode permission binds the main agent and every' 'SKILL.md: permissao vale para agente principal e subagentes'
Assert-TextContains $skill 'two explicit exceptions exist: the pre-authorized CodeGraph' 'SKILL.md: excecao 1 (preparacao CodeGraph)'
Assert-TextContains $skill 'The CodeGraph carve-out is the only' 'SKILL.md: carve-out de Git e unico e explicitamente delimitado'
Assert-TextContains $skill 'restricted to that path, never deleting files, and never any other Git state' 'SKILL.md: carve-out restrito a .gitignore + untrack do .codegraph'
Assert-TextContains $skill 'Git state only in the two steps that keep' 'SKILL.md: contrato descreve os dois passos de Git permitidos'
Assert-TextContains $skill 'only in `BUG.INV`, disposable temporary' 'SKILL.md: excecao 2 (BUG.INV em ambiente temporario descartavel)'
Assert-TextContains $skill 'never authorizes editing' 'SKILL.md: excecao nao autoriza edicao de codigo'
Assert-TextContains $skill 'staging, committing, or destructive use of real data' 'SKILL.md: excecao nao autoriza staging/commit/dado real destrutivo'
Assert-True (-not $skill.Contains('only the pre-authorized CodeGraph preparation exception applies')) 'SKILL.md: frase ambigua antiga removida'

Assert-TextContains $modes 'Per the permission rule in' 'modes.md BUG.INV: referencia a fonte principal'
Assert-TextContains $modes 'temporary state only, never product files, Git' 'modes.md BUG.INV: excecao restrita descrita em uma linha'
Assert-True (-not $modes.Contains('two explicit exceptions exist')) 'modes.md: regra principal nao duplicada'
Assert-True ($modes.Contains('A fix later goes through `BUG.FIX` or `DEBUG`')) 'modes.md BUG.INV: saida e proxima acao preservadas'

Write-Host '== brain_consultative_contract =='

Assert-FileExists -Path $brainPath -Message 'brain.md existe como referencia detalhada do modo'
Assert-TextContains $skill '| `BRAIN` | no-write |' 'SKILL.md: BRAIN na tabela como modo no-write'
Assert-TextContains $skill '`BRAIN` is the consultative mode' 'SKILL.md: natureza consultiva declarada'
Assert-TextContains $skill 'its restrictions prevail over the operational' 'SKILL.md: precedencia sobre excecoes operacionais dos outros modos'
Assert-TextContains $skill 'never closes by gate or transitions to another mode' 'SKILL.md: permanencia sem fechamento por gate nem transicao'
Assert-TextContains $skill 'consults an existing index only' 'SKILL.md: BRAIN nao herda a preparacao CodeGraph'

$brain = Get-Content -LiteralPath $brainPath -Raw -Encoding UTF8
Assert-TextContains $brain 'never permission to edit' 'brain.md: pedido de execucao nao e permissao de edicao'
Assert-TextContains $brain 'unambiguous explicit cancellation of BRAIN itself' 'brain.md: cancelamento explicito como unica saida do modo'
Assert-TextContains $brain 'single Markdown code block identified as `text`' 'brain.md: prompt do executor em bloco unico text'
Assert-TextContains $brain 'does not inherit the general pre-authorized CodeGraph preparation' 'brain.md: carve-out CodeGraph do BRAIN'
Assert-TextContains $brain 'behavioral contract' 'brain.md: limites do host declarados honestamente'

$codegraph = Get-Content -LiteralPath $codegraphPath -Raw -Encoding UTF8
Assert-TextContains $codegraph 'except the consultative `BRAIN`' 'codegraph: preparacao exceto no BRAIN'
Assert-TextContains $codegraph 'entry are the only Git-state steps' 'codegraph: untrack restrito ao caminho .codegraph'

Assert-TextContains $modes '## BRAIN' 'modes.md: modo BRAIN documentado'
Assert-TextContains $modes 'references/brain.md' 'modes.md: BRAIN aponta para a referencia detalhada'

$ahk = Get-Content -LiteralPath $ahkPath -Raw -Encoding UTF8
$numpadModes = @{
    'Numpad0' = 'PLAN'
    'Numpad1' = 'DELIVER'
    'Numpad2' = 'REVIEW'
    'Numpad3' = 'COMMIT'
    'Numpad4' = 'BUG.INV'
    'Numpad5' = 'BUG.FIX'
    'Numpad6' = 'DEBUG'
    'Numpad7' = 'AUDIT.FIX'
    'Numpad8' = 'BRAIN'
    'Numpad9' = 'RESEARCH.DEEP'
}
foreach ($numpad in @($numpadModes.Keys | Sort-Object)) {
    $expected = '{0}::PastePrompt("$workflows mode={1}")' -f $numpad, $numpadModes[$numpad]
    Assert-TextContains $ahk $expected ("AHK: {0} injeta {1}" -f $numpad, $numpadModes[$numpad])
}

Complete-Tests -Suite 'contract'
