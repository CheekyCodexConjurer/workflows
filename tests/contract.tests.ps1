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

Write-Host '== brain_grounded_delivery_contract =='

# Obrigacoes novas do BRAIN (rodada 2026-09-28): ancoragem no codigo antes de
# recomendar/afirmar, conferencia automatica da entrega do executor e relato
# curto do que foi conferido.
Assert-TextContains $brain '## Grounded in the code' 'brain.md: secao de ancoragem no codigo'
Assert-TextContains $brain 'Before recommending a feature or asserting something about the project' 'brain.md: examinar o codigo antes de recomendar ou afirmar'
Assert-TextContains $brain 'do not require investigating it' 'brain.md: pergunta conceitual nao exige investigar o repositorio'
Assert-TextContains $brain '## Checking a delivery' 'brain.md: secao de conferencia de entrega do executor'
Assert-TextContains $brain 'on its own initiative, without waiting for' 'brain.md: conferencia comeca por iniciativa propria'
Assert-TextContains $brain 'distinguish the delivered revision from later or' 'brain.md: distinguir versao entregue de alteracoes posteriores'
Assert-TextContains $brain 'requirements left out, error paths, edge cases' 'brain.md: examinar a area afetada inteira'
Assert-TextContains $brain 'without that correspondence is not' 'brain.md: testes passaram sem correspondencia nao e prova'
Assert-TextContains $brain 'state precisely what the' 'brain.md: dizer o que o executor precisa demonstrar'
Assert-TextContains $brain 'a general audit or an automatic repetition' 'brain.md: conferencia proporcional, sem auditoria geral nem repeticao'
Assert-TextContains $brain 'never promise the total absence' 'brain.md: sem promessa de ausencia total de falhas'
Assert-TextContains $brain 'Keep track, in the conversation, of the objective' 'brain.md: objetivo, decisoes e pendencias acompanhados na conversa'
Assert-TextContains $skill 'grounds recommendations in the code' 'SKILL.md: digest do BRAIN ancorado no codigo'
Assert-TextContains $skill 'checks executor deliveries on its own initiative' 'SKILL.md: digest confere entregas por iniciativa propria'
Assert-TextContains $modes 'checks a delivery from the executor on its own' 'modes.md: BRAIN confere entrega do executor por iniciativa propria'

$agents = Get-Content -LiteralPath $agentsPath -Raw -Encoding UTF8
# Fragmento acentuado montado por code points: as fontes PS deste repo sao
# ASCII-only (PowerShell 5.1 leria UTF-8 sem BOM como codepage ANSI).
$noDelegation = 'sem subagentes nem delega' + [char]0xE7 + [char]0xE3 + 'o a outros modelos'
Assert-TextContains $agents 'estritamente individual' 'AGENTS.md: BRAIN estritamente individual'
Assert-TextContains $agents $noDelegation 'AGENTS.md: sem subagentes nem delegacao'

$readme = Get-Content -LiteralPath $readmePath -Raw -Encoding UTF8
Assert-TextContains $readme 'estritamente individual' 'README: BRAIN estritamente individual'
$readmeDelivery = 'confere entregas por iniciativa pr' + [char]0xF3 + 'pria'
Assert-TextContains $readme $readmeDelivery 'README: BRAIN confere entregas por iniciativa propria'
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
$agentsStrict = $agents.TrimEnd("`r", "`n")
Assert-True ($blockMatch.Success -and ($blockText -ceq $agentsStrict)) 'README: bloco AGENTS.md byte a byte identico ao arquivo (CRLF e conteudo exatos)'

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

Write-Host '== preparation_reuse_contract =='

# PLAN deixou de ser modo: a preparacao passou a ser proporcional dentro dos
# modos que alteram algo e o reuso de trabalho anterior e regra cross-mode.
# Fragmentos de prosa que quebram linha no fonte sao conferidos sobre a versao
# com espacos normalizados (mesmas palavras, mesma ordem).
$skillFlat = $skill -replace '\s+', ' '

$tableModes = @([regex]::Matches($skill, '(?m)^\|\s*`([A-Z][A-Z0-9.]*)`\s*\|') |
    ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
Assert-Equal 9 $tableModes.Count 'SKILL.md: tabela de modos com nove linhas (mesmo regex do reload)'
Assert-True ($tableModes -notcontains 'PLAN') 'SKILL.md: PLAN nao esta entre os nove modos'
Assert-True (-not $skill.Contains('| `PLAN` |')) 'SKILL.md: nenhuma linha de tabela do modo PLAN'

# Escolha registrada: o prompt padrao do metadado de UI aponta para o unico modo
# geral de implementacao (a preparacao proporcional acontece dentro dele).
$skillYaml = Get-Content -LiteralPath (Join-Path $repo '.agents\skills\workflows\agents\openai.yaml') -Raw -Encoding UTF8
Assert-TextContains $skillYaml 'default_prompt: "$workflows mode=DELIVER"' 'openai.yaml: prompt padrao cita DELIVER, um modo existente'
Assert-True (-not $skillYaml.Contains('PLAN')) 'openai.yaml: metadado sem o modo removido'
$menuModes = @([regex]::Matches($readme, '(?m)^\$workflows mode=([A-Z][A-Z0-9.]*)\s') |
    ForEach-Object { $_.Groups[1].Value })
Assert-Equal 9 $menuModes.Count 'README: menu de comandos com nove modos'
Assert-Equal 9 (@($menuModes | Sort-Object -Unique).Count) 'README: menu sem modo repetido'
Assert-True ($menuModes -notcontains 'PLAN') 'README: menu sem o modo removido'

Assert-TextContains $skill '## Preparation and reuse' 'SKILL.md: secao de preparacao e reuso presente'
Assert-TextContains $skill 'Before editing anything in a mode that changes something' 'SKILL.md: preparacao proporcional antes de editar'
Assert-TextContains $skillFlat 'never require a document, report, or public checklist for every task' 'SKILL.md: preparacao sem documento, relatorio ou checklist obrigatorio'
Assert-TextContains $skillFlat 'An explicit request to only analyze or plan is respected' 'SKILL.md: pedido explicito de apenas analisar ou planejar e respeitado'
Assert-TextContains $skillFlat 'reuses the objectives, decisions, constraints, and findings' 'SKILL.md: reuso de objetivos, decisoes, restricoes e achados'
Assert-TextContains $skillFlat 'never treats a received conclusion as proven when the evidence is missing' 'SKILL.md: conclusao recebida sem evidencia nao vale como prova'
Assert-TextContains $skillFlat 'reuse existing evidence, investigate what is missing, and repeat a step only when there is a concrete reason' 'SKILL.md: reusar evidencia, investigar o que falta, repetir so com motivo'
Assert-TextContains $skillFlat 'a localized change never turns into a general audit' 'SKILL.md: mudanca localizada nao vira auditoria geral'
Assert-TextContains $skillFlat 'moving from one step to the next does not require new planning' 'SKILL.md: proxima etapa nao exige novo planejamento'
Assert-TextContains $skillFlat 'routine approval requests between preparation and execution do not exist' 'SKILL.md: sem aprovacao rotineira entre preparacao e execucao'

Assert-True (-not $modes.Contains('## PLAN')) 'modes.md: secao do modo PLAN removida'
Assert-TextContains $modes 'cross-mode rules owned' 'modes.md: preparacao e reuso sao regras cross-mode do SKILL.md'
Assert-TextContains $modes 'by `SKILL.md` (`Preparation and reuse`)' 'modes.md: nota aponta para a secao Preparation and reuse'
Assert-TextContains $modes 'recommend `DELIVER` when' 'modes.md REVIEW: recomenda DELIVER para trabalho estrutural'

Assert-True (-not $ahk.Contains('Numpad0::')) 'AHK: atalho Numpad0 do PLAN removido'
Assert-True (-not $ahk.Contains('mode=PLAN')) 'AHK: nenhum atalho injeta o modo PLAN'
Assert-TextContains $codegraph '- `DELIVER`: use early' 'codegraph: bullet do DELIVER cobre uso antecipado'
Assert-TextContains $codegraph 'before preparing the approach' 'codegraph: preparacao da abordagem no bullet do DELIVER'
Assert-TextContains $brain 'The executor reuses the block instead of redoing the analysis' 'brain.md: executor reusa o bloco em vez de refazer a analise'
Assert-TextContains $brain '(`SKILL.md`, `Preparation and reuse`)' 'brain.md: reuso aponta para a regra cross-mode do SKILL.md'

# Fragmentos acentuados montados por code points: as fontes PS deste repo sao
# ASCII-only (PowerShell 5.1 leria UTF-8 sem BOM como codepage ANSI).
$prepBeforeEdit = 'Antes de editar, fa' + [char]0xE7 + 'a prepara' + [char]0xE7 + [char]0xE3 + 'o proporcional'
$prepReuse = 'Reaproveite an' + [char]0xE1 + 'lise, plano e evid' + [char]0xEA + 'ncia v' + [char]0xE1 + 'lidos de trabalho'
Assert-TextContains $agents $prepBeforeEdit 'AGENTS.md: preparacao proporcional antes de editar'
Assert-TextContains $agents $prepReuse 'AGENTS.md: reuso de analise, plano e evidencia validos'

# O README documenta o contrato de nove modos (menu, tabela do numpad e os
# bullets de modos), a preparacao proporcional e a sincronia com nove modos; as
# assercoes abaixo o conferem. Como no SKILL.md, o README e conferido com
# espacos normalizados para nao depender da quebra de linha do paragrafo.
$readmeFlat = $readme -replace '\s+', ' '
Assert-TextContains $readmeFlat $prepBeforeEdit 'README: preparacao proporcional antes de editar'
Assert-TextContains $readmeFlat $prepReuse 'README: reuso de analise, plano e evidencia validos'
Assert-True (-not $readme.Contains('mode=PLAN')) 'README: sem referencias ao modo PLAN removido'
Assert-TextContains $readmeFlat 'Modos em sincronia (9)' 'README: sincronia documentada com nove modos'

Write-Host '== validation_review_parallel_contract =='

# Rodada 2026-09-28 (reduzir demora e retrabalho nos modos de entrega):
# validacao necessaria e reaproveitavel (executor e revisor compartilham
# resultados), revisao podendo comecar sobre o conjunto estavel com as
# verificacoes finais ainda rodando (aprovacao so com elas concluidas),
# contexto curto de revisao sem formulario/relatorio, correcao revalidando
# apenas a parte afetada e encerramento objetivo sem rodada extra automatica.
$reviewPath = Join-Path $repo '.agents\skills\workflows\references\review.md'
$commitPath = Join-Path $repo '.agents\skills\workflows\references\commit.md'
$review = Get-Content -LiteralPath $reviewPath -Raw -Encoding UTF8
$commit = Get-Content -LiteralPath $commitPath -Raw -Encoding UTF8
$reviewFlat = $review -replace '\s+', ' '
$commitFlat = $commit -replace '\s+', ' '
$delegationFlat = $delegation -replace '\s+', ' '

Assert-TextContains $reviewFlat 'maps the affected paths, invariants, and risks. This is working context, not a mandatory document' 'review.md: preparacao proporcional sem documento obrigatorio'
Assert-TextContains $reviewFlat 'When one uncertainty could invalidate the solution, resolve it' 'review.md: maior incerteza primeiro'
Assert-TextContains $reviewFlat 'Never add tests only to mirror the implementation, demand phrases, or inflate the number of checks' 'review.md: sem teste para espelhar implementacao ou inflar contagem'
Assert-TextContains $reviewFlat 'Executor and reviewer share the same results when they correspond to the code, configuration, and environment examined' 'review.md: resultados compartilhados entre executor e revisor'
Assert-TextContains $reviewFlat 'independence requires the reviewer''s own judgment over the implementation and the evidence, not repeating every command' 'review.md: independencia e julgamento proprio, nao repeticao de comandos'
Assert-TextContains $reviewFlat 'The review runs over the stable change set and may start while the final checks still run' 'review.md: revisao pode comecar com verificacoes finais em andamento'
Assert-TextContains $reviewFlat 'which are pending, and approval happens only when the required checks are complete and no blocking finding remains' 'review.md: aprovacao so com verificacoes exigidas concluidas'
Assert-TextContains $reviewFlat 'avoid running the same heavy checks at the same time or competing for the same resources' 'review.md: sem testes pesados duplicados em paralelo'
Assert-TextContains $reviewFlat 'do not invent activities to fill the wait' 'review.md: espera normal sem inventar atividade'
Assert-TextContains $reviewFlat 'The reviewer receives the context the author already has, as a short summary' 'review.md: contexto curto para o revisor'
Assert-TextContains $reviewFlat 'Never a mandatory form, parallel report, or tracking system' 'review.md: sem formulario/relatorio/sistema obrigatorio'
Assert-TextContains $reviewFlat 'without unnecessarily rebuilding the whole investigation' 'review.md: revisor nao reconstroi a investigacao inteira'
Assert-TextContains $reviewFlat 'only the affected validation and review are updated' 'review.md: mudanca durante a revisao atualiza so o afetado'
Assert-TextContains $reviewFlat 'There is no "approved with reservations" that softens a blocking finding' 'review.md: sem aprovado com ressalvas encobrindo impeditivo'
Assert-TextContains $reviewFlat 'reuse the reviewer and the previous context when available' 'review.md: reuso do revisor e do contexto anterior'
Assert-TextContains $reviewFlat 'no further audit, architecture reformulation, or optional improvement round starts automatically' 'review.md: encerramento sem rodada extra automatica'

Assert-TextContains $commit 'Confirm the baseline before work' 'commit.md: baseline conferido (nao gravado) antes do trabalho'
Assert-TextContains $commitFlat 'Proportional: a quick look for a small, known scope; the full state for a broad or cross-cutting change. A check, not a stored record' 'commit.md: baseline proporcional ao tamanho da mudanca'
Assert-Equal 1 ([regex]::Matches($commitFlat, [regex]::Escape('Only one executor changes the Git index or creates commits at a time')).Count) 'commit.md: regra de indice unico consolidada em uma unica frase'

Assert-TextContains $delegationFlat 'The review may start on the stable change set while the final checks still run and approves only when the required checks are complete' 'delegation.md: revisao paralela as verificacoes finais'
Assert-TextContains $delegationFlat 'A review request carries the short context the author already has' 'delegation.md: pedido de revisao carrega o contexto curto'
$delegationWait = 'waiting normally is fine ' + [char]0x2014 + ' do not invent activities to occupy the wait'
Assert-TextContains $delegationFlat $delegationWait 'delegation.md: espera normal sem atividade inventada'

Assert-TextContains $modes 'The independent review runs over the stable change set and may' 'modes.md DELIVER: revisao sobre o conjunto estavel'
Assert-TextContains $modes 'without unnecessarily rebuilding the whole investigation' 'modes.md REVIEW: contexto disponivel sem reconstruir investigacao'

Assert-TextContains $skillFlat 'When one uncertainty could invalidate the solution, resolve it' 'SKILL.md: maior incerteza primeiro antes de expandir'
Assert-TextContains $skillFlat 'confirm the baseline and the paths this task owns before work (proportional to the change, not a stored document)' 'SKILL.md: baseline proporcional no delivery gate'
Assert-TextContains $skillFlat 'integrated independent review that distributes over the delivery' 'SKILL.md: revisao integrada distribuida na entrega'

# Fragmentos acentuados montados por code points: as fontes PS deste repo sao
# ASCII-only (PowerShell 5.1 leria UTF-8 sem BOM como codepage ANSI).
$uncertainty = 'Se houver incerteza capaz de invalidar a solu' + [char]0xE7 + [char]0xE3 + 'o, confira-a'
$reviewParallel = 'a revis' + [char]0xE3 + 'o pode come' + [char]0xE7 + 'ar sobre o conjunto est' + [char]0xE1 + 'vel enquanto'
Assert-TextContains ($agents -replace '\s+', ' ') $uncertainty 'AGENTS.md: incerteza invalidante conferida cedo'
Assert-TextContains ($agents -replace '\s+', ' ') $reviewParallel 'AGENTS.md: revisao pode comecar sobre o conjunto estavel'
Assert-TextContains $readmeFlat $uncertainty 'README: incerteza invalidante conferida cedo'
Assert-TextContains $readmeFlat $reviewParallel 'README: revisao pode comecar sobre o conjunto estavel'

# Rodada 2026-09-30 (revisao integrada distribuida): "integrated review" cobre a
# entrega inteira — partes estaveis revisadas durante o desenvolvimento, varios
# revisores independentes em paralelo, aprovacao final reutilizando as revisoes
# validas — sem revisao por micro-alteracao nem cascatas.
$modesReview = $modes -replace '\s+', ' '
Assert-TextContains $reviewFlat 'Reviews distribute over the delivery' 'review.md: revisoes distribuidas na entrega'
Assert-TextContains $reviewFlat 'a part is reviewed as soon as it is stable' 'review.md: parte revisada assim que estavel'
Assert-TextContains $reviewFlat 'the review of one part continues while other parts are still being implemented' 'review.md: revisao de uma parte sobrepoe a implementacao das outras'
Assert-TextContains $reviewFlat 'a native call that opens a single reviewer is a tool, not an obligation to concentrate the whole review in it' 'review.md: uma chamada nao obriga a concentrar a revisao'
Assert-TextContains $reviewFlat 'Final approval covers the assembled result and reuses the valid reviews' 'review.md: aprovacao final reune as revisoes validas'
Assert-TextContains $reviewFlat 'without a single reviewer repeating coverage another valid review already provides' 'review.md: sem revisor unico repetindo cobertura ja valida'
Assert-TextContains $reviewFlat 'A valid review is not repeated without a concrete change' 'review.md: revisao valida nao se repete sem mudanca concreta'
Assert-TextContains $skillFlat 'stable parts reviewed during development, possibly by several non-author reviewers working in parallel' 'SKILL.md: partes estaveis durante o desenvolvimento, revisores em paralelo'
Assert-TextContains $skillFlat 'the final approval reusing the valid reviews to cover the assembled result' 'SKILL.md: aprovacao final reutiliza as revisoes validas'
Assert-TextContains $skillFlat 'stable parts are reviewed as they become available and several reviewers may work in parallel' 'SKILL.md Subagents: partes estaveis revisadas, revisores em paralelo'
Assert-TextContains $skillFlat 'Outside `BRAIN` the objective is speed' 'SKILL.md: objetivo de velocidade qualificado fora do BRAIN'
Assert-TextContains $delegationFlat 'Stable parts are reviewed while they are developed, several non-author reviewers may work in parallel over different areas' 'delegation.md: partes estaveis revisadas, revisores em paralelo'
Assert-TextContains $delegationFlat 'Budgets differ per run type' 'delegation.md: limites por tipo de run (one-shot x simultaneo)'
Assert-TextContains $delegationFlat 'A refused batch is not the end of delegation' 'delegation.md: lote recusado nao encerra a delegacao'
Assert-TextContains $delegationFlat 'Independent review opens fresh non-author children as the need arises' 'delegation.md: revisores abrem conforme a necessidade'
Assert-TextContains $modesReview 'Reviews distribute over the delivery: stable parts are reviewed while they develop, several independent reviewers may work in parallel, and the final approval reuses the valid reviews' 'modes.md DELIVER: revisoes distribuidas na entrega'
Assert-TextContains $commitFlat 'The delivery gets integrated independent review' 'commit.md: revisao integrada da entrega'
Assert-TextContains $commitFlat 'zero blockers covering the committed content before the first commit' 'commit.md: zero bloqueios cobrindo o conteudo gravado'
$reviewParts = 'partes est' + [char]0xE1 + 'veis s' + [char]0xE3 + 'o revisadas durante o desenvolvimento'
Assert-TextContains ($agents -replace '\s+', ' ') $reviewParts 'AGENTS.md: partes estaveis revisadas durante o desenvolvimento'
Assert-TextContains $readmeFlat $reviewParts 'README: partes estaveis revisadas durante o desenvolvimento'
$finalApprovalReuses = 'a aprova' + [char]0xE7 + [char]0xE3 + 'o final re' + [char]0xFA + 'ne as revis' + [char]0xF5 + 'es v' + [char]0xE1 + 'lidas'
Assert-TextContains ($agents -replace '\s+', ' ') $finalApprovalReuses 'AGENTS.md: aprovacao final reune as revisoes validas'
Assert-TextContains $readmeFlat $finalApprovalReuses 'README: aprovacao final reune as revisoes validas'

Write-Host '== execution_by_result_and_dependencies_contract =='

# Rodada 2026-09-28 (execucao por resultado e dependencias): o contrato organiza
# o trabalho pelo resultado observavel e pelas dependencias dentro da preparacao
# normal, delega tambem a execucao (parte delegada investiga/implementa/verifica;
# quantidade ajustavel, sem numero fixo, exemplos nao sao limite), prova o caminho
# completo do pedido assim que houver a primeira solucao utilizavel, descarta a
# configuracao da sessao antes de atribuir falha ao projeto e espera normalmente
# quando so resta uma dependencia exigida.
$modesFlat = $modes -replace '\s+', ' '
$agentsFlat = $agents -replace '\s+', ' '

Assert-TextContains $skillFlat 'Preparation also organizes the work by result and dependencies' 'SKILL.md: preparacao organizada por resultado e dependencias'
Assert-TextContains $skillFlat 'name the observable result that means done' 'SKILL.md: resultado observavel nomeado'
Assert-TextContains $skillFlat 'separate what can advance together from what has to wait on another part' 'SKILL.md: o que avanca junto x o que depende'
Assert-TextContains $skillFlat 'start the part that blocks the rest' 'SKILL.md: comeca pelo que bloqueia o restante'
Assert-TextContains $skillFlat 'inside the normal preparation, with no extra document, checklist, or approval step' 'SKILL.md: organizacao dentro da preparacao normal, sem etapa extra'
Assert-TextContains $skillFlat 'adjusting that number as the work evolves' 'SKILL.md: quantidade de subagentes ajustavel durante o trabalho'
Assert-TextContains $skillFlat 'examples never imply a fixed number' 'SKILL.md: exemplos nao sao limite'
Assert-TextContains $skillFlat 'Delegation includes execution, not only investigation and review' 'SKILL.md: delegacao cobre a execucao'
Assert-TextContains $skillFlat 'distribute independent parts as soon as they can advance, defining each part''s responsibility and how it connects to the others' 'SKILL.md: partes distribuidas com responsabilidade e conexao definidas'
Assert-TextContains $skillFlat 'a delegated part may investigate, implement, and verify itself under the mode''s permission' 'SKILL.md: parte delegada investiga, implementa e verifica'
Assert-TextContains $skillFlat 'The main agent remains responsible for the result and works on the part that unlocks the delivery' 'SKILL.md: principal mantem a responsabilidade pelo resultado'
Assert-TextContains $skillFlat 'continue a part as soon as its dependencies are resolved instead of waiting for every front' 'SKILL.md: parte segue quando as dependencias resolvem'
Assert-TextContains $skillFlat 'small or tightly interconnected tasks can stay with one agent' 'SKILL.md: tarefa pequena ou interligada pode ficar com um agente'
Assert-TextContains $skillFlat 'expected behavior (the observable result), what can advance together and what depends on what' 'SKILL.md FRAME: resultado observavel e dependencias'
Assert-TextContains $skillFlat 'prioritize the part that blocks the rest' 'SKILL.md WORK: prioridade para a parte que bloqueia'
Assert-TextContains $skillFlat 'check the full path the request needs as soon as a first usable solution exists' 'SKILL.md VERIFY: caminho completo conferido cedo'

Assert-TextContains $reviewFlat 'prove the full path the request needs end to end' 'review.md: caminho completo de ponta a ponta'
Assert-TextContains $reviewFlat 'a completed intermediate step is not proof that the requested behavior works' 'review.md: etapa intermediaria nao comprova o pedido'
Assert-TextContains $reviewFlat 'That result stays valid as evidence while its inputs are applicable' 'review.md: conferencia cedo vale como evidencia posterior'
Assert-TextContains $reviewFlat 'rule out the session''s own settings' 'review.md: descartar configuracao da sessao antes de acusar o projeto'
Assert-TextContains $reviewFlat 'run the check in an adequate, controlled environment' 'review.md: ambiente controlado na conferencia'
Assert-TextContains $reviewFlat 'fix the environment instead of reporting a defect' 'review.md: corrige o ambiente em vez de reportar defeito'
Assert-TextContains $reviewFlat 'covering the changed part and its consequences' 'review.md: mudanca na revisao cobre a parte afetada e consequencias'
$reviewWaitDep = 'The same applies when only the remaining required dependency is pending'
Assert-TextContains $reviewFlat $reviewWaitDep 'review.md: espera normal com dependencia unica pendente'

Assert-TextContains $delegationFlat 'Execution belongs here as well: a bounded part of the change can be delegated whole' 'delegation.md: execucao delegavel por inteiro'
Assert-TextContains $delegationFlat 'instead of leaving implementation with the main agent by default' 'delegation.md: implementacao nao fica por padrao no principal'
Assert-TextContains $delegationFlat '## Organizing by result and dependencies' 'delegation.md: secao organizacao por resultado e dependencias'
Assert-TextContains $delegationFlat 'Distribute independent parts as soon as there is enough context, each with its responsibility and how it connects to the others' 'delegation.md: distribuicao com contexto suficiente'
Assert-TextContains $delegationFlat 'a part may include investigating, implementing, and verifying its own slice under the mode''s permission' 'delegation.md: fatia inclui investigar, implementar e verificar'
$delegationDep = 'Proceed with a part once its dependencies are resolved ' + [char]0x2014 + ' do not wait for every front when only one is still needed'
Assert-TextContains $delegationFlat $delegationDep 'delegation.md: segue sem esperar todas as frentes'
Assert-TextContains $delegationFlat 'There is no fixed or recommended number of agents, and the examples in this reference are illustrations' 'delegation.md: sem numero fixo nem recomendado'
Assert-TextContains $delegationFlat 'each part''s responsibility and how the parts connect' 'delegation.md: pedido multi-frente define responsabilidade e conexao'

Assert-TextContains $modesFlat 'organized by the observable result and its dependencies' 'modes.md DELIVER: organizacao por resultado e dependencias'
Assert-TextContains $modesFlat 'use subagents (delegation covers execution too)' 'modes.md DELIVER: delegacao cobre a execucao'
Assert-TextContains $modesFlat 'prove the full requested path as soon as a first usable solution exists' 'modes.md DELIVER: caminho completo cedo'

# Fragmentos acentuados montados por code points: as fontes PS deste repo sao
# ASCII-only (PowerShell 5.1 leria UTF-8 sem BOM como codepage ANSI).
$orgResult = 'organizada pelo resultado e pelas depend' + [char]0xEA + 'ncias'
$startsBlock = 'come' + [char]0xE7 + 'ando pelo que segura o restante'
$distributeParts = 'distribua partes independentes assim que houver contexto suficiente'
$adjustCount = 'ajustando a quantidade durante o trabalho'
$fullPath = 'uma etapa intermedi' + [char]0xE1 + 'ria conclu' + [char]0xED + 'da n' + [char]0xE3 + 'o comprova o pedido'
$earlyPath = 'confira o caminho completo assim que houver a primeira solu' + [char]0xE7 + [char]0xE3 + 'o utiliz' + [char]0xE1 + 'vel'
$noFixed = 'n' + [char]0xE3 + 'o existe n' + [char]0xFA + 'mero fixo nem recomendado'
$examplesNotLimit = 'exemplos n' + [char]0xE3 + 'o s' + [char]0xE3 + 'o limite'
$deliverEarly = 'confira o caminho completo antes de expandir'
$delegExecutable = 'delega' + [char]0xE7 + [char]0xE3 + 'o cobrindo a execu' + [char]0xE7 + [char]0xE3 + 'o com quantidade ajust' + [char]0xE1 + 'vel'

Assert-TextContains $agentsFlat $orgResult 'AGENTS.md: preparacao organizada por resultado e dependencias'
Assert-TextContains $agentsFlat $startsBlock 'AGENTS.md: comeca pelo que segura o restante'
Assert-TextContains $agentsFlat $distributeParts 'AGENTS.md: partes independentes distribuidas com contexto'
Assert-TextContains $agentsFlat $adjustCount 'AGENTS.md: quantidade ajustada durante o trabalho'
Assert-TextContains $agentsFlat $fullPath 'AGENTS.md: etapa intermediaria nao comprova o pedido'
Assert-TextContains $agentsFlat $earlyPath 'AGENTS.md: caminho completo conferido cedo'

Assert-TextContains $readmeFlat $orgResult 'README: preparacao organizada por resultado e dependencias'
Assert-TextContains $readmeFlat $distributeParts 'README: partes independentes distribuidas com contexto'
Assert-TextContains $readmeFlat $adjustCount 'README: quantidade ajustada durante o trabalho'
Assert-TextContains $readmeFlat $noFixed 'README: sem numero fixo nem recomendado'
Assert-TextContains $readmeFlat $examplesNotLimit 'README: exemplos nao sao limite'
Assert-TextContains $readmeFlat $deliverEarly 'README DELIVER: caminho completo antes de expandir'
Assert-TextContains $readmeFlat $fullPath 'README: etapa intermediaria nao comprova o pedido'
Assert-TextContains $readmeFlat $delegExecutable 'README: descricao da suite cita a rodada em Testes'

# --- Registro do objetivo e checklist (rodada v1.7.0) -------------------------
Assert-TextContains $skill '## Objective record and progress checklist' 'SKILL.md: secao do registro do objetivo'
Assert-TextContains $skillFlat 'the objective record and progress checklist' 'SKILL.md: descricao cita o registro do objetivo'
Assert-TextContains $skillFlat 'opens the record of the objective before the work' 'SKILL.md: registro aberto antes do trabalho'
Assert-TextContains $skillFlat 'so the record survives an interruption' 'SKILL.md: registro sobrevive a interrupcao'
Assert-TextContains $skillFlat 'An obligation does not stop existing because an item was cancelled, replaced, or forgotten' 'SKILL.md: obrigacao nao some por item cancelado/substituido/esquecido'
Assert-TextContains $skillFlat 'check the pendings against the record' 'SKILL.md: pendencias conferidas antes de encerrar'
Assert-TextContains $skillFlat 'a failure never cancels an obligation by itself' 'SKILL.md: falha nao cancela obrigacao sozinha'
Assert-TextContains $skillFlat '`BRAIN` declares no objective and keeps no record' 'SKILL.md: BRAIN nao abre registro'

Assert-TextContains $delegationFlat 'Under Hermes Agent the native `todo_list`' 'delegation.md: lista nativa carrega o registro'
Assert-TextContains $delegationFlat 'an item cancelled or replaced does not erase the obligation' 'delegation.md: cancelar item nao apaga a obrigacao'
Assert-TextContains $delegationFlat 'closed objectives stay as history' 'delegation.md: objetivos concluidos ficam como historico'

Assert-TextContains $modesFlat 'Open the record of the objective' 'modes.md DELIVER: abre o registro do objetivo'
Assert-TextContains $modesFlat 'a resumed or compacted session continues from the pending item without re-deriving the plan' 'modes.md DELIVER: retomada do pendente sem refazer o plano'
Assert-TextContains $modesFlat 'Before closing, check the pendings against the record' 'modes.md DELIVER: pendencias conferidas antes de encerrar'

# Fragmentos acentuados montados por code points (fontes PS deste repo sao ASCII-only).
$opensRecord = 'abre o registro do objetivo antes de'
$resumePending = 'retome do pendente'
$failureNoCancel = 'falha n' + [char]0xE3 + 'o cancela sozinha uma obriga' + [char]0xE7 + [char]0xE3 + 'o'
$noRecordBrain = 'n' + [char]0xE3 + 'o abre registro de objetivo'
$nativeList = 'a lista nativa (`todo_list`), que sobrevive a interrup' + [char]0xE7 + [char]0xE3 + 'o e compacta' + [char]0xE7 + [char]0xE3 + 'o'
Assert-TextContains $agentsFlat $opensRecord 'AGENTS.md: registro aberto antes de comecar'
Assert-TextContains $agentsFlat $resumePending 'AGENTS.md: retoma do pendente'
Assert-TextContains $agentsFlat $failureNoCancel 'AGENTS.md: falha nao cancela obrigacao sozinha'
Assert-TextContains $agentsFlat $noRecordBrain 'AGENTS.md: BRAIN nao abre registro'
Assert-TextContains $readmeFlat $opensRecord 'README: registro aberto antes de comecar'
Assert-TextContains $readmeFlat $nativeList 'README: lista nativa sobrevive a interrupcao e compactacao'
Assert-TextContains $readmeFlat $failureNoCancel 'README: falha nao cancela obrigacao sozinha'

Assert-TextContains $readmeFlat 'na rodada do registro do objetivo, os pinos novos' 'README: secao Testes cita a rodada do registro do objetivo'
Assert-TextContains $readmeFlat 'checklist do objetivo' 'README: arvore cita a checklist do objetivo em delegation.md'

$evaluationText = Get-Content -LiteralPath $evaluationPath -Raw -Encoding UTF8
$evalVersion = '**Vers' + [char]0xE3 + 'o:** 1.9.0'
Assert-TextContains $evaluationText $evalVersion 'evaluation: arquivo na versao 1.9.0 desta rodada'

Write-Host '== speed_parallel_default_contract =='

# Rodada 2026-09-30 (velocidade por padrao): o objetivo passa a ser entregar o
# pedido o mais rapido possivel, o paralelismo vira postura padrao fora do
# BRAIN (todas as frentes prontas despachadas de uma vez, agentes baratos, sem
# conservar contagem) e uma restricao de delegacao sem motivo concreto no
# pedido deixa de vincular -- com motivo operacional declarado ou insistencia
# consciente depois do aviso ela volta a valer. Velocidade nunca enfraquece
# validacao nem revisao.
Assert-TextContains $skillFlat 'Outside `BRAIN` the objective is speed: deliver the request as fast as possible' 'SKILL.md: objetivo de velocidade qualificado fora do BRAIN'
$foraBrain = 'Fora do `BRAIN`, o objetivo '
Assert-TextContains ($agents -replace '\s+', ' ') $foraBrain 'AGENTS.md: qualificador fora do BRAIN no objetivo de velocidade'
Assert-TextContains $readmeFlat $foraBrain 'README: qualificador fora do BRAIN no objetivo de velocidade'
Assert-TextContains $skillFlat 'Parallelism is the default posture, not an option' 'SKILL.md: paralelismo como postura padrao'
Assert-TextContains $skillFlat 'dispatch every ready front in one wave before waiting' 'SKILL.md: frentes prontas despachadas de uma vez'
Assert-TextContains $skillFlat 'agents are cheap, so do not conserve their count' 'SKILL.md: agentes baratos, sem conservar contagem'
Assert-TextContains $skillFlat 'Serialize only true dependencies or shared exclusive resources' 'SKILL.md: serializa so dependencia real ou recurso exclusivo'
Assert-TextContains $skillFlat 'speed never weakens validation or the review' 'SKILL.md: velocidade nao enfraquece validacao/revisao'
Assert-TextContains $skillFlat 'is obsolete boilerplate and does not bind' 'SKILL.md: restricao sem motivo nao vincula'
Assert-TextContains $skillFlat 'it is never extended to read-only investigation' 'SKILL.md: restricao nao se estende a somente-leitura'
Assert-TextContains $skillFlat 'the agent parallelizes while recording that in one line' 'SKILL.md: registro em uma linha ao paralelizar'
Assert-TextContains $skillFlat 'knowingly reintroduces it after the note' 'SKILL.md: insistencia consciente depois do aviso vincula'
Assert-TextContains $skillFlat 'a deliberate exception with a named reason, never the default posture' 'SKILL.md: trabalho direto e excecao deliberada'

Assert-TextContains $delegationFlat '## Speed is the objective' 'delegation.md: secao do objetivo de velocidade'
Assert-TextContains $delegationFlat 'Deliver the request as fast as possible, in every mode outside' 'delegation.md: objetivo em todo modo fora do BRAIN'
Assert-TextContains $delegationFlat 'The default posture is parallel' 'delegation.md: postura padrao paralela'
Assert-TextContains $delegationFlat 'useful parallelism has no fixed or recommended number' 'delegation.md: paralelismo util sem numero fixo'
Assert-TextContains $delegationFlat 'never trade validation or review for speed' 'delegation.md: sem trocar validacao/revisao por velocidade'
Assert-TextContains $delegationFlat 'is obsolete boilerplate and does not bind' 'delegation.md: restricao sem motivo nao vincula'
Assert-TextContains $delegationFlat 'states an operational reason' 'delegation.md: motivo operacional vincula'
Assert-TextContains $delegationFlat 'a deliberate exception with a named reason, never the default posture' 'delegation.md: trabalho direto e excecao deliberada'

# Fragmentos acentuados montados por code points: as fontes PS deste repo sao
# ASCII-only (PowerShell 5.1 leria UTF-8 sem BOM como codepage ANSI).
$maxUsefulSubagents = 'use o m' + [char]0xE1 + 'ximo de subagentes ' + [char]0xFA + 'teis'
$deliverFastest = 'entregar o que foi pedido o mais r' + [char]0xE1 + 'pido poss' + [char]0xED + 'vel'
$parallelizeDefault = 'paralelize por padr' + [char]0xE3 + 'o'
$oneWave = 'despache todas as frentes independentes prontas de uma s' + [char]0xF3 + ' vez antes de esperar'
$agentsAreCheap = 'agentes s' + [char]0xE3 + 'o baratos, ent' + [char]0xE3 + 'o n' + [char]0xE3 + 'o conserve a contagem'
$onlyRealDependency = 'Serialize apenas depend' + [char]0xEA + 'ncia real ou recurso exclusivo compartilhado'
$noWeaken = 'velocidade nunca enfraquece valida' + [char]0xE7 + [char]0xE3 + 'o nem revis' + [char]0xE3 + 'o'
$obsoleteBoilerplate = 'boilerplate obsoleto: n' + [char]0xE3 + 'o vincula'
$notExtended = 'n' + [char]0xE3 + 'o se estende a investiga' + [char]0xE7 + [char]0xE3 + 'o somente-leitura'
$oneLineRecord = 'paraleliza registrando isso em uma linha'
$operationalReason = 'motivo operacional declarado'
$knowinglyAfterNote = 'reintroduzir a restri' + [char]0xE7 + [char]0xE3 + 'o conscientemente ap' + [char]0xF3 + 's o aviso'
$speedRoundReadme = 'na rodada da velocidade por padr' + [char]0xE3 + 'o, os pinos novos'
$treeParallel = 'paralelismo por padr' + [char]0xE3 + 'o) e checklist do objetivo'

Assert-TextContains $agentsFlat $maxUsefulSubagents 'AGENTS.md: maximo de subagentes uteis'
Assert-TextContains $agentsFlat $deliverFastest 'AGENTS.md: entregar o pedido o mais rapido possivel'
Assert-TextContains $agentsFlat $parallelizeDefault 'AGENTS.md: paralelize por padrao'
Assert-TextContains $agentsFlat $oneWave 'AGENTS.md: frentes prontas de uma so vez'
Assert-TextContains $agentsFlat $agentsAreCheap 'AGENTS.md: agentes baratos, sem conservar contagem'
Assert-TextContains $agentsFlat $onlyRealDependency 'AGENTS.md: serializa so dependencia real ou recurso exclusivo'
Assert-TextContains $agentsFlat $noWeaken 'AGENTS.md: velocidade nao enfraquece validacao/revisao'
Assert-TextContains $agentsFlat $obsoleteBoilerplate 'AGENTS.md: boilerplate obsoleto nao vincula'
Assert-TextContains $agentsFlat $notExtended 'AGENTS.md: restricao nao se estende a somente-leitura'
Assert-TextContains $agentsFlat $oneLineRecord 'AGENTS.md: registro em uma linha'
Assert-TextContains $agentsFlat $operationalReason 'AGENTS.md: motivo operacional declarado vincula'
Assert-TextContains $agentsFlat $knowinglyAfterNote 'AGENTS.md: insistencia consciente depois do aviso'

Assert-TextContains $readmeFlat $maxUsefulSubagents 'README: bloco espelha o maximo de subagentes uteis'
Assert-TextContains $readmeFlat $deliverFastest 'README: bloco espelha o objetivo de velocidade'
Assert-TextContains $readmeFlat $speedRoundReadme 'README: secao Testes cita a rodada da velocidade por padrao'
Assert-TextContains $readmeFlat $treeParallel 'README: arvore cita paralelismo por padrao em delegation.md'

Complete-Tests -Suite 'contract'
