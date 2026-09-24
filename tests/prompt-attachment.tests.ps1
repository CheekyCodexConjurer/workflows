#Requires -Version 5.1
# Suite do atalho Ctrl+CapsLock+V: fontes, .gitignore, harness deterministico da
# lib e o atalho real (driver em dois processos) quando o pad esta ativo.
. "$PSScriptRoot\Common.ps1"

$repo          = Split-Path -Parent $PSScriptRoot
$padPath       = Join-Path $repo 'ahk\workflows_prompt_pad.ahk'
$libPath       = Join-Path $repo 'ahk\lib\prompt_attachment.ahk'
$readmePath    = Join-Path $repo 'README.md'
$reloadScript  = Join-Path $repo 'ahk\reload-prompt-pad.ps1'
$harnessPath   = Join-Path $repo 'tests\ahk\prompt-attachment.harness.ahk'
$driverPath    = Join-Path $repo 'tests\ahk\prompt-attachment.driver.ahk'
$powerShellExe = Join-Path $PSHOME 'powershell.exe'

$pad    = Get-Content -LiteralPath $padPath -Raw -Encoding UTF8
$lib    = Get-Content -LiteralPath $libPath -Raw -Encoding UTF8
$readme = Get-Content -LiteralPath $readmePath -Raw -Encoding UTF8

function Read-CheckResults {
    param([Parameter(Mandatory)][string]$Path)
    $checks = @{}
    $stamps = @{}
    foreach ($line in @(Get-Content -LiteralPath $Path -Encoding UTF8)) {
        if ($line -match '^CHECK;([^;]+);(PASS|FAIL);(.*)$') {
            $checks[$Matches[1]] = [pscustomobject]@{ Status = $Matches[2]; Detail = $Matches[3] }
        }
        elseif ($line -match '^(FILE|EXPECTED|WINDOW);([^;]*);(.*)$') {
            $stamps[("{0};{1}" -f $Matches[1], $Matches[2])] = $Matches[3]
        }
    }
    return @{ Checks = $checks; Stamps = $stamps }
}

function Assert-AllChecksPass {
    param([Parameter(Mandatory)][hashtable]$Checks, [string]$Context = 'checks')
    foreach ($name in @($Checks.Keys | Sort-Object)) {
        Assert-True ($Checks[$name].Status -eq 'PASS') ("{0}: {1} -> {2} ({3})" -f $Context, $name, $Checks[$name].Status, $Checks[$name].Detail)
    }
}

function Test-BytesEqual {
    param([byte[]]$A, [byte[]]$B)
    if ($A.Length -ne $B.Length) { return $false }
    for ($i = 0; $i -lt $A.Length; $i++) {
        if ($A[$i] -ne $B[$i]) { return $false }
    }
    return $true
}

function Test-NoBom {
    param([byte[]]$Bytes)
    return -not ($Bytes.Length -ge 3 -and $Bytes[0] -eq 0xEF -and $Bytes[1] -eq 0xBB -and $Bytes[2] -eq 0xBF)
}

Write-Host '== prompt_attachment_sources =='

$numpad = [ordered]@{
    Numpad0 = 'PLAN'; Numpad1 = 'DELIVER'; Numpad2 = 'REVIEW'; Numpad3 = 'COMMIT'; Numpad4 = 'BUG.INV'
    Numpad5 = 'BUG.FIX'; Numpad6 = 'DEBUG'; Numpad7 = 'AUDIT.FIX'; Numpad8 = 'BRAIN'; Numpad9 = 'RESEARCH.DEEP'
}
foreach ($key in $numpad.Keys) {
    $expected = '{0}::PastePrompt("$workflows mode={1}")' -f $key, $numpad[$key]
    Assert-TextContains -Text $pad -Fragment $expected -Message ("pad mantem o atalho {0}" -f $key)
}

Assert-TextContains -Text $pad -Fragment '#HotIf GetKeyState("Ctrl")' -Message 'pad define o bloco do Ctrl para o novo atalho'
Assert-TextContains -Text $pad -Fragment 'CapsLock & v::AttachClipboardPrompt()' -Message 'pad define Ctrl+CapsLock+V'
$ctrlBlockStart = $pad.IndexOf('#HotIf GetKeyState("Ctrl")')
$ctrlBlockEnd = $pad.IndexOf('#HotIf', $ctrlBlockStart + 1)
$ctrlBlock = if ($ctrlBlockStart -ge 0 -and $ctrlBlockEnd -gt $ctrlBlockStart) { $pad.Substring($ctrlBlockStart, $ctrlBlockEnd - $ctrlBlockStart) } else { '' }
Assert-True ($ctrlBlock.Length -gt 0) 'bloco do Ctrl delimitado'
Assert-True (-not $ctrlBlock.Contains('ScrollLock')) 'atalho do Ctrl nao depende de ScrollLock'
Assert-TextContains -Text $pad -Fragment 'A_ScriptDir . "\..\.local\prompts"' -Message 'pad deriva o diretorio de prompts do script'
Assert-TextContains -Text $pad -Fragment '*CapsLock::CapsLockNoop()' -Message 'pad suprime o toggle nativo apenas no prefixo do combo'
Assert-TextContains -Text $pad -Fragment 'CapsLock up::ToggleCapsLock()' -Message 'pad restaura o CapsLock normal no key-up'
Assert-TextContains -Text $pad -Fragment 'SetCapsLockState GetKeyState("CapsLock", "T") ? "Off" : "On"' -Message 'pad alterna o CapsLock explicitamente fora do combo'
Assert-True (-not $pad.Contains('E:\Repositories\workflows')) 'pad sem caminho absoluto hardcoded'

Assert-TextContains -Text $pad -Fragment 'case "focus_changed":' -Message 'pad trata o status focus_changed'
Assert-TextContains -Text $pad -Fragment 'Prompt salvo; colagem enviada' -Message 'pad reporta sucesso como colagem enviada'
Assert-TextContains -Text $pad -Fragment 'Prompt salvo; colagem cancelada' -Message 'pad reporta o cancelamento por foco honestamente'
Assert-TextContains -Text $pad -Fragment 'Prompt salvo; falha na colagem' -Message 'pad reporta erro de colagem com o arquivo salvo'
Assert-TextContains -Text $pad -Fragment 'Falha ao salvar prompt' -Message 'pad reporta erro sem arquivo salvo'
Assert-TextContains -Text $pad -Fragment 'result.HasProp("filePath")' -Message 'pad decide a mensagem de erro pelo filePath retornado'
$padWarningBranches = ([regex]::Matches($pad, 'result\.HasProp\("warning"\)')).Count
Assert-True ($padWarningBranches -ge 3) 'pad anexa o aviso de clipboard em todos os ramos (ok/foco/erro)'
Assert-True ($pad -notmatch '(?i)anexad') 'pad nunca afirma que o prompt foi anexado'
Assert-True ($pad -notmatch '(?i)anexar') 'pad nao fala em anexar (o app pode ignorar o FileDrop)'

Assert-TextContains -Text $lib -Fragment 'PromptAttachment_Attach' -Message 'lib expoe o orquestrador'
Assert-TextContains -Text $lib -Fragment 'ClipboardAll()' -Message 'lib salva o clipboard completo'
Assert-TextContains -Text $lib -Fragment 'A_Clipboard := saved' -Message 'lib restaura o clipboard completo'
Assert-TextContains -Text $lib -Fragment 'SetClipboardData", "uint", 15' -Message 'lib usa CF_HDROP no clipboard'
Assert-TextContains -Text $lib -Fragment 'GlobalAlloc", "uint", 0x42' -Message 'lib aloca memoria movel para o FileDrop'
Assert-TextContains -Text $lib -Fragment 'FileOpen(filePath, "w", "UTF-8-RAW")' -Message 'lib grava UTF-8 sem BOM'
Assert-TextContains -Text $lib -Fragment 'Critical "On"' -Message 'lib protege a secao critica'
Assert-True ($lib -notmatch '(?i)sqlite') 'lib sem banco'
Assert-True ($lib -notmatch '(?i)\.json') 'lib sem metadata json'
Assert-True (-not $lib.Contains('E:\Repositories')) 'lib sem caminho absoluto hardcoded'

Assert-TextContains -Text $lib -Fragment 'PromptAttachment_Attach(promptsDir, delayMs := 300, targetHwnd := 0)' -Message 'lib expoe delay e janela de destino na assinatura'
Assert-TextContains -Text $lib -Fragment 'WinExist("A")' -Message 'lib captura a janela ativa como destino padrao'
Assert-TextContains -Text $lib -Fragment 'WinActive("ahk_id " targetHwnd)' -Message 'lib confirma o foco antes de colar'
Assert-True (-not $lib.Contains('WinActivate')) 'lib nunca rouba foco (sem WinActivate)'
Assert-TextContains -Text $lib -Fragment 'focus_changed' -Message 'lib retorna focus_changed sem colar'
Assert-TextContains -Text $lib -Fragment 'GetClipboardSequenceNumber' -Message 'lib decide a restauracao pela sequencia do clipboard'
Assert-TextContains -Text $lib -Fragment 'nao impede outros aplicativos' -Message 'lib documenta que Critical protege apenas as threads do script'

Assert-TextContains -Text $readme -Fragment 'Ctrl + CapsLock + V' -Message 'README documenta o atalho'
Assert-TextContains -Text $readme -Fragment '.local/prompts/' -Message 'README documenta o local dos prompts'

$ignoreExample = Get-ChildOutput -Command 'git' -Arguments @('-C', $repo, 'check-ignore', '.local/prompts/example.md')
Assert-Equal 0 $ignoreExample.ExitCode '.local/prompts e ignorado pelo Git'
$ignoreLib = Get-ChildOutput -Command 'git' -Arguments @('-C', $repo, 'check-ignore', 'ahk/lib/prompt_attachment.ahk')
Assert-True ($ignoreLib.ExitCode -ne 0) 'ahk/lib nao e ignorado pelo Git'

Write-Host '== prompt_attachment_reload_sync =='

$listOnly = Get-ChildOutput -Command $powerShellExe -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $reloadScript, '-ListOnly')
Assert-Equal 0 $listOnly.ExitCode 'reload -ListOnly termina com codigo 0'
Assert-TextContains -Text $listOnly.Output -Fragment 'Modos em sincronia (10)' -Message 'reload ve dez modos em sincronia'

$exeMatch = [regex]::Match($listOnly.Output, '(?m)^EXE;(.+)$')
if (-not $exeMatch.Success) {
    Assert-True $false 'AutoHotkey indisponivel; testes de execucao nao podem rodar'
    Complete-Tests -Suite 'prompt-attachment'
}
$ahkExe = $exeMatch.Groups[1].Value.Trim()
Assert-True (Test-Path -LiteralPath $ahkExe -PathType Leaf) 'executavel do AutoHotkey resolvido'

Write-Host '== prompt_attachment_harness =='

$tempRoot = New-TempRoot -Name 'prompt-attachment'
$harnessResults = Join-Path $tempRoot 'harness_results.txt'
$harnessWork = Join-Path $tempRoot 'work'
$harnessRun = Get-ChildOutput -Command $ahkExe -Arguments @($harnessPath, $harnessResults, $harnessWork)
Assert-Equal 0 $harnessRun.ExitCode ("harness termina com codigo 0 ({0})" -f ($harnessRun.Output.Trim()))
Assert-FileExists -Path $harnessResults -Message 'harness produziu o arquivo de resultados'

$harness = Read-CheckResults -Path $harnessResults
Assert-True ($harness.Checks.Count -ge 60) ("harness executou a matriz completa ({0} checks)" -f $harness.Checks.Count)
Assert-AllChecksPass -Checks $harness.Checks -Context 'harness'

foreach ($name in @(
    'basic_file_created', 'basic_drop_path', 'basic_clipboard_restored', 'basic_file_persists',
    'unicode_status', 'crlf_status', 'lf_status', 'unique_distinct', 'nested_dir',
    'notext_hdrop_no_paste', 'notext_empty_status', 'rich_custom_restored',
    'fail_clipboard_kept', 'reentry_files', 'user_clipboard_restored',
    'focus_wrong_status', 'focus_wrong_no_paste', 'focus_wrong_file_kept',
    'focus_wrong_clipboard_text', 'focus_wrong_no_drop',
    'focus_bogus_status', 'focus_bogus_no_paste', 'focus_bogus_clipboard_kept',
    'explicit_target_status', 'explicit_target_paste', 'explicit_target_drop', 'explicit_target_clipboard'
)) {
    Assert-True ($harness.Checks.ContainsKey($name)) ("harness inclui o check {0}" -f $name)
}

$fixtures = @{
    basic   = @{ Text = 'conteudo basico do prompt'; Cr = $false }
    unicode = @{ Text = $null; Cr = $false }
    crlf    = @{ Text = "linha1`r`nlinha2`r`nlinha3`r`n"; Cr = $true }
    lf      = @{ Text = "linha1`nlinha2`nlinha3"; Cr = $false }
}
foreach ($case in @('basic', 'unicode', 'crlf', 'lf')) {
    $mdFile = $harness.Stamps["FILE;$case"]
    $expectedFile = $harness.Stamps["EXPECTED;$case"]
    Assert-True ([bool]$mdFile) ("{0}: caminho do .md registrado" -f $case)
    Assert-True ([bool]$expectedFile) ("{0}: caminho esperado registrado" -f $case)
    if (-not $mdFile -or -not $expectedFile) { continue }

    $mdBytes = [IO.File]::ReadAllBytes($mdFile)
    $expectedBytes = [IO.File]::ReadAllBytes($expectedFile)
    Assert-True (Test-NoBom -Bytes $mdBytes) ("{0}: .md em UTF-8 sem BOM" -f $case)
    Assert-True (Test-BytesEqual -A $mdBytes -B $expectedBytes) ("{0}: bytes do .md iguais ao texto do clipboard" -f $case)

    $decoded = [Text.Encoding]::UTF8.GetString($mdBytes)
    $fixture = $fixtures[$case]
    if ($fixture.Text) {
        Assert-True ($decoded -ceq $fixture.Text) ("{0}: conteudo verbatim" -f $case)
    }
    if ($case -eq 'unicode') {
        Assert-True ($decoded.Contains('PT-BR') -and $decoded.Contains([string][char]0x00E7) -and
            $decoded.Contains([string][char]0x2014) -and $decoded.Contains([string][char]0x6F22) -and
            $decoded.Contains([string][char]0x03A9) -and $decoded.Contains([char]::ConvertFromUtf32(0x1F680))) `
            'unicode: pontos de codigo preservados'
    }
    $hasCr = @($mdBytes | Where-Object { $_ -eq 0x0D }).Count -gt 0
    Assert-Equal $fixture.Cr $hasCr ("{0}: quebras de linha preservadas" -f $case)
}

Write-Host '== prompt_attachment_driver =='

$driverSource = Get-Content -LiteralPath $driverPath -Raw -Encoding UTF8
Assert-TextContains -Text $driverSource -Fragment 'SetScrollLockState "Off"' -Message 'driver normaliza o ScrollLock antes do fluxo off'
Assert-TextContains -Text $driverSource -Fragment 'SetScrollLockState scrollOriginal' -Message 'driver restaura o ScrollLock original'
Assert-TextContains -Text $driverSource -Fragment 'SetCapsLockState capsOriginal' -Message 'driver restaura o CapsLock original'
Assert-TextContains -Text $driverSource -Fragment 'RunExternalUpdateFlow()' -Message 'driver inclui o cenario de atualizacao externa do clipboard'

$padProcs = @(Get-CimInstance Win32_Process -Filter "Name LIKE 'AutoHotkey%'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.ToLowerInvariant().Contains($padPath.ToLowerInvariant()) })
if ($padProcs.Count -eq 0) {
    Write-Host '  SKIP  pad do repositorio nao esta rodando; driver do atalho real nao executado'
}
else {
    $driverResults = Join-Path $tempRoot 'driver_results.txt'
    $driverRun = Get-ChildOutput -Command $ahkExe -Arguments @($driverPath, $driverResults, 'broker')
    Assert-Equal 0 $driverRun.ExitCode ("driver termina com codigo 0 ({0})" -f ($driverRun.Output.Trim()))
    Assert-FileExists -Path $driverResults -Message 'driver produziu o arquivo de resultados'

    $driver = Read-CheckResults -Path $driverResults
    Assert-AllChecksPass -Checks $driver.Checks -Context 'driver'
    foreach ($name in @(
        'off_file_created', 'off_drop_path', 'off_clipboard_restored', 'off_caps_unchanged',
        'on_file_created', 'on_drop_path', 'on_clipboard_restored', 'on_caps_unchanged',
        'capslock_alone_toggles',
        'external_drop_seen', 'external_file_kept', 'external_file_content', 'external_clipboard_preserved'
    )) {
        Assert-True ($driver.Checks.ContainsKey($name)) ("driver inclui o check {0}" -f $name)
    }
    foreach ($key in @($driver.Stamps.Keys)) {
        if ($key -like 'FILE;*') {
            Remove-Item -LiteralPath $driver.Stamps[$key] -ErrorAction SilentlyContinue
        }
    }
}

Complete-Tests -Suite 'prompt-attachment'
