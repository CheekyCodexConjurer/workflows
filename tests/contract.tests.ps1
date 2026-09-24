#Requires -Version 5.1
# Regressao deterministica do contrato: a regra de permissao no-write vive em
# SKILL.md (fonte principal) e o BUG.INV a referencia sem duplicar; o modo BRAIN
# (permanencia consultiva, estritamente individual, precedencia, carve-out
# CodeGraph), o desenho de dois aplicativos e o mapeamento do numpad ficam
# fixados aqui.
. "$PSScriptRoot\Common.ps1"

$repo = Split-Path -Parent $PSScriptRoot
$skillPath = Join-Path $repo '.agents\skills\workflows\SKILL.md'
$modesPath = Join-Path $repo '.agents\skills\workflows\references\modes.md'
$brainPath = Join-Path $repo '.agents\skills\workflows\references\brain.md'
$delegationPath = Join-Path $repo '.agents\skills\workflows\references\delegation.md'
$codegraphPath = Join-Path $repo '.agents\skills\codegraph\SKILL.md'
$agentsPath = Join-Path $repo 'AGENTS.md'
$readmePath = Join-Path $repo 'README.md'
$evaluationPath = Join-Path $repo 'tests\evaluation\modes-evaluation.md'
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

Write-Host '== brain_strictly_individual_contract =='

Assert-TextContains $skill 'except inside `BRAIN`, which is strictly individual' 'SKILL.md Subagents: BRAIN e a excecao estritamente individual'
Assert-TextContains $skill 'model performs every read, research, analysis, and review personally' 'SKILL.md Subagents: leitura/pesquisa/analise/revisao pessoais no BRAIN'
Assert-TextContains $skill 'subagents and no delegation to other models' 'SKILL.md Subagents: sem subagentes nem delegacao a outros modelos'
Assert-TextContains $skill 'over the general delegation permission of this section' 'SKILL.md Subagents: restricao prevalece sobre a permissao geral'
Assert-TextContains $skill 'never delegating to subagents or other models' 'SKILL.md Modes: individualidade declarada no preambulo'
Assert-TextContains $skill 'and it never delegates' 'SKILL.md: fechamento do BRAIN sem delegacao'

Assert-TextContains $modes 'except `BRAIN`, which is strictly individual' 'modes.md: preambulo excetua o BRAIN'
Assert-TextContains $modes 'read, research, analysis, and review personally, with no subagents and no' 'modes.md: preambulo sem subagentes no BRAIN'
Assert-TextContains $modes 'No-write, consultative, strictly individual' 'modes.md BRAIN: linha do modo com individualidade'
Assert-TextContains $modes 'and no delegation to other models, not even for reading or searching' 'modes.md BRAIN: sem delegacao nem para ler/pesquisar'

Assert-TextContains $brain '## No subagents' 'brain.md: secao sem subagentes'
Assert-TextContains $brain 'No subagent is created and nothing is' 'brain.md: nenhum subagente criado'
Assert-TextContains $brain 'this restriction prevails over the general delegation' 'brain.md: restricao prevalece sobre a delegacao geral'

$delegation = Get-Content -LiteralPath $delegationPath -Raw -Encoding UTF8
Assert-TextContains $delegation 'strictly individual, no subagents and no delegation to other models' 'delegation.md: BRAIN estritamente individual'
Assert-TextContains $delegation 'Never in `BRAIN`: the mode is strictly individual' 'delegation.md: regra nunca-no-BRAIN'

$codegraph = Get-Content -LiteralPath $codegraphPath -Raw -Encoding UTF8
Assert-TextContains $codegraph 'except the consultative `BRAIN`' 'codegraph: preparacao exceto no BRAIN'
Assert-TextContains $codegraph 'entry are the only Git-state steps' 'codegraph: untrack restrito ao caminho .codegraph'
Assert-TextContains $codegraph 'Inside `BRAIN` there are no subagents at all' 'codegraph: BRAIN sem subagentes'

Assert-TextContains $modes '## BRAIN' 'modes.md: modo BRAIN documentado'
Assert-TextContains $modes 'references/brain.md' 'modes.md: BRAIN aponta para a referencia detalhada'

$agents = Get-Content -LiteralPath $agentsPath -Raw -Encoding UTF8
# Fragmento acentuado montado por code points: as fontes PS deste repo sao
# ASCII-only (PowerShell 5.1 leria UTF-8 sem BOM como codepage ANSI).
$noDelegation = 'sem subagentes nem delega' + [char]0xE7 + [char]0xE3 + 'o a outros modelos'
Assert-TextContains $agents 'estritamente individual' 'AGENTS.md: BRAIN estritamente individual'
Assert-TextContains $agents $noDelegation 'AGENTS.md: sem subagentes nem delegacao'

$readme = Get-Content -LiteralPath $readmePath -Raw -Encoding UTF8
Assert-TextContains $readme 'estritamente individual' 'README: BRAIN estritamente individual'
Assert-TextContains $readme $noDelegation 'README: sem subagentes nem delegacao'
Assert-TextContains $readme 'scripts\sync-delivery.ps1' 'README: passo unico de sincronizacao documentado'
Assert-TextContains $readme '-DistributionRoot' 'README: parametro DistributionRoot documentado'
Assert-TextContains $readme '-DryRun' 'README: parametro DryRun documentado'
Assert-TextContains $readme 'Nada a fazer' 'README: reexecucao sem mudancas documentada'
Assert-TextContains $readme 'caminho absoluto' 'README: atalho cola somente o caminho absoluto'
Assert-TextContains $readme 'sem anexo, sem frases e sem enviar' 'README: atalho sem anexo, sem frases e sem envio'
Assert-TextContains $readme 'quem interpreta o caminho' 'README: atalho cola o caminho como texto; o app interpreta'
Assert-True (-not $readme.Contains('colado como attachment')) 'README: frase antiga de attachment removida'

Write-Host '== readme_agents_block_identity =='

$blockMatch = [regex]::Match($readme, '(?s)## Bloco AGENTS\.md.*?```markdown\r?\n(.*?)\r?\n```')
Assert-True ($blockMatch.Success) 'README: bloco AGENTS.md presente'
$blockText = ''
if ($blockMatch.Success) { $blockText = $blockMatch.Groups[1].Value }
$blockText = ($blockText -replace "`r`n", "`n"); $blockText = $blockText.TrimEnd("`n")
$agentsNorm = ($agents -replace "`r`n", "`n"); $agentsNorm = $agentsNorm.TrimEnd("`n")
Assert-True ($blockMatch.Success -and ($blockText -ceq $agentsNorm)) 'README: bloco AGENTS.md byte a byte identico ao arquivo'

Write-Host '== removed_host_absent_from_docs =='

# O token e montado por concatenacao para a busca textual do repositorio
# continuar limpa (nenhum vestigio textual do host removido).
$removedHost = 'Open' + 'Code'
$docPaths = @($skillPath, $modesPath, $brainPath, $delegationPath, $codegraphPath, $agentsPath, $readmePath, $evaluationPath)
foreach ($docPath in $docPaths) {
    $docText = Get-Content -LiteralPath $docPath -Raw -Encoding UTF8
    Assert-True (-not ($docText -match ('(?i)' + [regex]::Escape($removedHost)))) ("docs sem o host removido: {0}" -f (Split-Path -Leaf $docPath))
}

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
