#Requires AutoHotkey v2.0
#SingleInstance Off
; Harness deterministico do prompt attachment: valida a lib (arquivo .md, o
; caminho colado como TEXTO puro, dois estagios de conferencia de foco,
; restauracao do clipboard por prova de sequencia e reentrada) sem depender dos
; aplicativos de destino. Saida em linhas CHECK;.
; O roubo de foco do estagio "before_paste" e injetado de forma deterministica:
; WM_DESTROYCLIPBOARD (0x307) e entregue de forma sincrona ao dono anterior
; durante o EmptyClipboard da propria escrita; o handler ativa a janela errada
; exatamente entre as duas conferencias de foco.
#Include ..\..\ahk\lib\prompt_attachment.ahk

SetWorkingDir A_ScriptDir
global resultsFile := A_Args.Length >= 1 ? A_Args[1] : A_ScriptDir "\harness_results.txt"
global workDir := A_Args.Length >= 2 ? A_Args[2] : A_ScriptDir "\harness_work"
global passCount := 0
global failCount := 0
global targetHwnd := 0
global altHwnd := 0
global pasteHits := 0
global pasteText := ""
global pasteHadDrop := false
global dropCount := 0
global reentryStatus := ""
global reentryPath := ""
global stealFocusAtDestroy := ""
global injectExternalOnPaste := ""

if FileExist(workDir)
    DirDelete workDir, true
DirCreate workDir
try FileDelete resultsFile

Result(line) {
    global resultsFile
    FileAppend line "`n", resultsFile, "UTF-8-RAW"
}

Check(name, cond, detail := "") {
    global passCount, failCount
    if cond {
        passCount += 1
        Result "CHECK;" name ";PASS;" detail
    } else {
        failCount += 1
        Result "CHECK;" name ";FAIL;" detail
    }
}

FileStamp(name, path) {
    Result "FILE;" name ";" path
}

WriteExpected(name, text, dir) {
    path := dir . "\expected_" . name . ".txt"
    f := FileOpen(path, "w", "UTF-8-RAW")
    f.Write(text)
    f.Close()
    Result "EXPECTED;" name ";" path
}

CountFiles(dir) {
    if !DirExist(dir)
        return 0
    count := 0
    Loop Files, dir "\*.md"
        count += 1
    return count
}

; Comparacao byte a byte da codificacao UTF-16 de duas strings: prova que o
; texto colado e igual ao caminho sem depender de normalizacao de exibicao.
BytesEqualUtf16(a, b) {
    lenA := StrPut(a, "UTF-16") * 2
    lenB := StrPut(b, "UTF-16") * 2
    if (lenA != lenB)
        return false
    bufA := Buffer(lenA, 0)
    bufB := Buffer(lenB, 0)
    StrPut(a, bufA, "UTF-16")
    StrPut(b, bufB, "UTF-16")
    Loop lenA {
        if (NumGet(bufA, A_Index - 1, "uchar") != NumGet(bufB, A_Index - 1, "uchar"))
            return false
    }
    return true
}

GlobalFromString(s) {
    h := DllCall("GlobalAlloc", "uint", 0x42, "uptr", StrPut(s, "UTF-16") * 2, "ptr")
    p := DllCall("GlobalLock", "ptr", h, "ptr")
    StrPut(s, p, "UTF-16")
    DllCall("GlobalUnlock", "ptr", h)
    return h
}

; Fixture local: clipboard com SOMENTE um FileDrop (CF_HDROP) para o cenario
; "sem texto". A lib nao escreve mais esse formato.
SetClipboardFileDropOnly(path) {
    size := 20 + StrPut(path, "UTF-16") * 2 + 2
    hMem := DllCall("GlobalAlloc", "uint", 0x42, "uptr", size, "ptr")
    pMem := DllCall("GlobalLock", "ptr", hMem, "ptr")
    NumPut("uint", 20, "int", 0, "int", 0, "int", 0, "int", 1, pMem)
    StrPut(path, pMem + 20, "UTF-16")
    DllCall("GlobalUnlock", "ptr", hMem)
    if !PromptAttachment_OpenClipboard(A_ScriptHwnd) {
        DllCall("GlobalFree", "ptr", hMem)
        throw Error("OpenClipboard falhou no setup")
    }
    DllCall("EmptyClipboard")
    DllCall("SetClipboardData", "uint", 15, "ptr", hMem, "ptr")
    DllCall("CloseClipboard")
}

ReadDropPath(&count) {
    count := 0
    if !DllCall("IsClipboardFormatAvailable", "uint", 15)
        return ""
    if !PromptAttachment_OpenClipboard(0)
        return ""
    h := DllCall("GetClipboardData", "uint", 15, "ptr")
    path := ""
    if h {
        count := DllCall("shell32\DragQueryFileW", "ptr", h, "uint", 0xFFFFFFFF, "ptr", 0, "uint", 0)
        if (count >= 1) {
            buf := Buffer(4096, 0)
            DllCall("shell32\DragQueryFileW", "ptr", h, "uint", 0, "ptr", buf, "uint", 2048)
            path := StrGet(buf, "UTF-16")
        }
    }
    DllCall("CloseClipboard")
    return path
}

SetClipboardTextAndCustom(text, fmt, payload) {
    hText := GlobalFromString(text)
    hCustom := GlobalFromString(payload)
    if !PromptAttachment_OpenClipboard(A_ScriptHwnd)
        throw Error("OpenClipboard falhou no setup")
    DllCall("EmptyClipboard")
    DllCall("SetClipboardData", "uint", 13, "ptr", hText, "ptr")
    DllCall("SetClipboardData", "uint", fmt, "ptr", hCustom, "ptr")
    DllCall("CloseClipboard")
}

ReadCustomFormat(fmt) {
    if !DllCall("IsClipboardFormatAvailable", "uint", fmt)
        return "<missing>"
    if !PromptAttachment_OpenClipboard(0)
        return "<open-failed>"
    h := DllCall("GetClipboardData", "uint", fmt, "ptr")
    p := DllCall("GlobalLock", "ptr", h, "ptr")
    s := StrGet(p, "UTF-16")
    DllCall("GlobalUnlock", "ptr", h)
    DllCall("CloseClipboard")
    return s
}

; Intercepta o ^v enviado pela lib na janela alvo: registra o texto exato que
; estava no clipboard e se havia CF_HDROP, e (no cenario "atualizacao externa")
; troca o conteudo por um texto externo durante a espera pos-paste.
HandleKey(wParam, lParam, msg, hwnd) {
    global pasteHits, pasteText, pasteHadDrop, injectExternalOnPaste
    try {
        if (wParam = 0x56) {
            if GetKeyState("Ctrl") {
                pasteHits += 1
                pasteText := A_Clipboard
                pasteHadDrop := DllCall("IsClipboardFormatAvailable", "uint", 15) ? true : false
                if (injectExternalOnPaste != "") {
                    external := injectExternalOnPaste
                    injectExternalOnPaste := ""
                    A_Clipboard := external
                }
            }
            return 1
        }
    } catch {
        return 0
    }
    return 0
}

; WM_DESTROYCLIPBOARD chega ao dono anterior dentro do EmptyClipboard da
; escrita: e o ponto exato entre a conferencia de foco apos a preparacao e o
; Ctrl+V. Com o alvo armado, rouba o foco de forma deterministica.
HandleClipboardDestroy(wParam, lParam, msg, hwnd) {
    global stealFocusAtDestroy
    try {
        if (stealFocusAtDestroy != "") {
            target := stealFocusAtDestroy
            stealFocusAtDestroy := ""
            if WinExist("ahk_id " target)
                WinActivate "ahk_id " target
        }
    } catch {
    }
    return 0
}

FocusTarget() {
    global targetHwnd
    Loop 20 {
        WinActivate "ahk_id " targetHwnd
        Sleep 50
        if WinActive("ahk_id " targetHwnd)
            return true
    }
    return false
}

AttachFresh(promptsDir, delay, inject := "", stealTo := 0) {
    global pasteHits, pasteText, pasteHadDrop, injectExternalOnPaste, stealFocusAtDestroy
    pasteHits := 0
    pasteText := ""
    pasteHadDrop := false
    FocusTarget()
    injectExternalOnPaste := inject
    if (stealTo)
        stealFocusAtDestroy := stealTo
    return PromptAttachment_Attach(promptsDir, delay)
}

ReentryCall() {
    global reentryStatus, reentryPath, workDir
    r := PromptAttachment_Attach(workDir . "\prompts", 120)
    reentryStatus := r.status
    if (r.status = "ok")
        reentryPath := r.filePath
}

global userClip := ClipboardAll()
global initialText := A_Clipboard

g := Gui("+AlwaysOnTop")
g.Show("w320 h80")
targetHwnd := g.Hwnd
g.Move(50, 50)
; Janela "errada" do teste: precisa poder ser ativada (o roubo de foco do
; estagio "before_paste" depende disso), por isso sem a opcao NoActivate.
alt := Gui("+AlwaysOnTop")
alt.Show("w220 h60")
alt.Move(480, 320)
altHwnd := alt.Hwnd
FocusTarget()
OnMessage(0x100, HandleKey)
OnMessage(0x307, HandleClipboardDestroy)
SendMode "Input"

promptsDir := workDir . "\prompts"

; --- basic: o caminho e colado como texto puro (sem FileDrop) ---
text := "conteudo basico do prompt"
A_Clipboard := text
Sleep 100
WriteExpected "basic", text, workDir
before := CountFiles(promptsDir)
res := AttachFresh(promptsDir, 300)
Check "basic_status", res.status = "ok", res.status
Check "basic_dir_autocreated", DirExist(promptsDir), promptsDir
Check "basic_file_created", CountFiles(promptsDir) - before = 1, CountFiles(promptsDir)
Check "basic_file_exists", FileExist(res.filePath) != "", res.filePath
Check "basic_name_pattern", RegExMatch(res.filePath, "\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{3}\.md$"), res.fileName
Check "basic_paste_received", pasteHits >= 1, pasteHits
Check "basic_paste_text", pasteText = res.filePath, pasteText
Check "basic_paste_no_filedrop", !pasteHadDrop, pasteHadDrop
Check "basic_paste_utf16_bytes", BytesEqualUtf16(pasteText, res.filePath), StrPut(pasteText, "UTF-16") . "/" . StrPut(res.filePath, "UTF-16")
Check "basic_clipboard_restored", A_Clipboard = text, A_Clipboard
Check "basic_file_persists", FileExist(res.filePath) != "", res.filePath
FileStamp "basic", res.filePath
Result "PASTE;basic;" pasteText

; --- unicode ---
utext := "Ação — café, coração; 漢字; Ω; 🚀 PT-BR"
A_Clipboard := utext
Sleep 100
WriteExpected "unicode", utext, workDir
res := AttachFresh(promptsDir, 300)
Check "unicode_status", res.status = "ok", res.status
Check "unicode_paste_text", pasteText = res.filePath, pasteText
Check "unicode_clipboard_restored", A_Clipboard = utext, A_Clipboard
FileStamp "unicode", res.filePath
Result "PASTE;unicode;" pasteText

; --- multiline CRLF ---
ctext := "linha1`r`nlinha2`r`nlinha3`r`n"
A_Clipboard := ctext
Sleep 100
WriteExpected "crlf", ctext, workDir
res := AttachFresh(promptsDir, 300)
Check "crlf_status", res.status = "ok", res.status
Check "crlf_paste_text", pasteText = res.filePath, pasteText
Check "crlf_clipboard_restored", A_Clipboard = ctext, A_Clipboard
FileStamp "crlf", res.filePath

; --- multiline LF ---
ltext := "linha1`nlinha2`nlinha3"
A_Clipboard := ltext
Sleep 100
WriteExpected "lf", ltext, workDir
res := AttachFresh(promptsDir, 300)
Check "lf_status", res.status = "ok", res.status
Check "lf_clipboard_restored", A_Clipboard = ltext, A_Clipboard
FileStamp "lf", res.filePath

; --- unique names in rapid sequence ---
names := []
Loop 3 {
    A_Clipboard := "rapido " . A_Index
    Sleep 100
    r := AttachFresh(promptsDir, 120)
    if (r.status = "ok")
        names.Push(r.filePath)
}
Check "unique_count", names.Length = 3, names.Length
Check "unique_distinct", names.Length = 3 && names[1] != names[2] && names[2] != names[3] && names[1] != names[3], ""
Loop names.Length {
    Check "unique_exists_" . A_Index, FileExist(names[A_Index]) != "", names[A_Index]
}

; --- nested prompts dir autocreated ---
nested := workDir . "\nested\deep\prompts"
A_Clipboard := "nested"
Sleep 100
r := AttachFresh(nested, 120)
Check "nested_status", r.status = "ok", r.status
Check "nested_dir", DirExist(nested), nested
Check "nested_file", FileExist(r.filePath) != "", r.filePath
Check "nested_paste_text", pasteText = r.filePath, pasteText

; --- prompts dir with SPACES and ACCENTS: pasted text byte by byte ---
accentDir := workDir . "\prompts com acento ção"
accentText := "espacos e acentos ção"
A_Clipboard := accentText
Sleep 100
res := AttachFresh(accentDir, 300)
Check "accent_status", res.status = "ok", res.status
Check "accent_dir", DirExist(accentDir), accentDir
Check "accent_file", res.HasProp("filePath") && FileExist(res.filePath) != "", res.HasProp("filePath") ? res.filePath : "<sem filePath>"
Check "accent_path_has_space_and_accent", res.HasProp("filePath") && InStr(res.filePath, "prompts com acento ção") && InStr(res.filePath, ".md"), res.HasProp("filePath") ? res.filePath : ""
Check "accent_paste_text_bytes", BytesEqualUtf16(pasteText, res.filePath), StrPut(pasteText, "UTF-16") . "/" . StrPut(res.filePath, "UTF-16")
Check "accent_paste_no_filedrop", !pasteHadDrop, pasteHadDrop
Check "accent_clipboard_restored", A_Clipboard = accentText, A_Clipboard
FileStamp "accent", res.filePath
Result "PASTE;accent;" pasteText

; --- no text: empty and whitespace ---
A_Clipboard := ""
Sleep 100
before := CountFiles(promptsDir)
r := AttachFresh(promptsDir, 120)
Check "notext_empty_status", r.status = "notext", r.status
Check "notext_empty_no_file", CountFiles(promptsDir) = before, ""
A_Clipboard := "   "
Sleep 100
r := AttachFresh(promptsDir, 120)
Check "notext_blank_status", r.status = "notext", r.status

; --- no text: clipboard with FileDrop only ---
dropSrc := workDir . "\drop-source.md"
FileAppend "origem", dropSrc, "UTF-8-RAW"
SetClipboardFileDropOnly(dropSrc)
Sleep 100
before := CountFiles(promptsDir)
r := AttachFresh(promptsDir, 120)
Check "notext_filedrop_status", r.status = "notext", r.status
Check "notext_filedrop_no_file", CountFiles(promptsDir) = before, ""
Check "notext_filedrop_no_paste", pasteHits = 0, pasteHits
keptDrop := ReadDropPath(&dropCount)
Check "notext_filedrop_clipboard_kept", keptDrop = dropSrc && dropCount = 1, keptDrop . " count=" . dropCount

; --- rich clipboard preserved (text + custom format) ---
fmt := DllCall("RegisterClipboardFormat", "wstr", "WorkflowsTestFormat")
richText := "clipboard rico"
SetClipboardTextAndCustom(richText, fmt, "payload-123")
Sleep 100
res := AttachFresh(promptsDir, 300)
Check "rich_status", res.status = "ok", res.status
Check "rich_text_restored", A_Clipboard = richText, A_Clipboard
Check "rich_custom_restored", ReadCustomFormat(fmt) = "payload-123", ReadCustomFormat(fmt)
Check "rich_paste_received", pasteHits >= 1, pasteHits
Check "rich_paste_text", pasteText = res.filePath, pasteText

; --- failure before the write keeps the clipboard ---
blocked := workDir . "\blocked"
FileAppend "nao e diretorio", blocked, "UTF-8-RAW"
A_Clipboard := "texto antes da falha"
Sleep 100
before := CountFiles(promptsDir)
r := AttachFresh(blocked, 120)
Check "fail_status", r.status = "error", r.status
Check "fail_clipboard_kept", A_Clipboard = "texto antes da falha", A_Clipboard
Check "fail_no_paste", pasteHits = 0, pasteHits
Check "fail_no_file", CountFiles(promptsDir) = before, ""
Check "fail_source_untouched", FileExist(blocked) != "", ""
Check "fail_no_warning", !r.HasProp("warning"), r.HasProp("warning") ? r.warning : ""

; --- rapid reentry (deferred while busy) ---
A_Clipboard := "reentrada"
Sleep 100
before := CountFiles(promptsDir)
reentryStatus := ""
reentryPath := ""
SetTimer ReentryCall, -150
r := AttachFresh(promptsDir, 700)
Check "reentry_status", r.status = "ok", r.status
Check "reentry_second", reentryStatus = "ok" || reentryStatus = "busy", reentryStatus
expected := reentryStatus = "ok" ? 2 : 1
Check "reentry_files", CountFiles(promptsDir) - before = expected, CountFiles(promptsDir)
Check "reentry_distinct", reentryStatus != "ok" || (reentryPath != "" && reentryPath != r.filePath), reentryPath
Check "reentry_clipboard", A_Clipboard = "reentrada", A_Clipboard

; --- focus changed before the preparation: explicit target that is not active ---
focusText := "foco mudou"
A_Clipboard := focusText
Sleep 100
before := CountFiles(promptsDir)
pasteHits := 0
pasteText := ""
pasteHadDrop := false
FocusTarget()
r := PromptAttachment_Attach(promptsDir, 120, altHwnd)
Check "focus_wrong_status", r.status = "focus_changed", r.status
Check "focus_wrong_stage", r.HasProp("stage") && r.stage = "before_prepare", r.HasProp("stage") ? r.stage : "<sem stage>"
Check "focus_wrong_no_paste", pasteHits = 0, pasteHits
Check "focus_wrong_file_kept", r.HasProp("filePath") && FileExist(r.filePath) != "", r.HasProp("filePath") ? r.filePath : "<sem filePath>"
Check "focus_wrong_file_created", CountFiles(promptsDir) - before = 1, CountFiles(promptsDir)
Check "focus_wrong_clipboard_text", A_Clipboard = focusText, A_Clipboard
Check "focus_wrong_no_filedrop", !pasteHadDrop, pasteHadDrop
Check "focus_wrong_no_warning", !r.HasProp("warning"), r.HasProp("warning") ? r.warning : ""
Check "focus_wrong_no_focus_steal", WinActive("ahk_id " targetHwnd), WinGetTitle("A")

; --- focus changed after the preparation: injected between the two checks ---
midText := "foco mudou depois da preparacao"
A_Clipboard := midText
Sleep 100
before := CountFiles(promptsDir)
pasteHits := 0
pasteText := ""
pasteHadDrop := false
FocusTarget()
stealFocusAtDestroy := altHwnd
r := PromptAttachment_Attach(promptsDir, 120, targetHwnd)
Check "focus_mid_status", r.status = "focus_changed", r.status
Check "focus_mid_stage", r.HasProp("stage") && r.stage = "before_paste", r.HasProp("stage") ? r.stage : "<sem stage>"
Check "focus_mid_steal_consumed", stealFocusAtDestroy = "", stealFocusAtDestroy
Check "focus_mid_no_paste", pasteHits = 0, pasteHits
Check "focus_mid_file_kept", r.HasProp("filePath") && FileExist(r.filePath) != "", r.HasProp("filePath") ? r.filePath : "<sem filePath>"
Check "focus_mid_file_created", CountFiles(promptsDir) - before = 1, CountFiles(promptsDir)
Check "focus_mid_clipboard_text", A_Clipboard = midText, A_Clipboard
Check "focus_mid_no_warning", !r.HasProp("warning"), r.HasProp("warning") ? r.warning : ""
Check "focus_mid_no_focus_steal_back", WinActive("ahk_id " altHwnd), WinGetTitle("A")

; --- focus changed: bogus hwnd -> no paste, file kept, clipboard intact ---
A_Clipboard := focusText
Sleep 100
before := CountFiles(promptsDir)
pasteHits := 0
pasteText := ""
pasteHadDrop := false
FocusTarget()
r := PromptAttachment_Attach(promptsDir, 120, 123456789)
Check "focus_bogus_status", r.status = "focus_changed", r.status
Check "focus_bogus_stage", r.HasProp("stage") && r.stage = "before_prepare", r.HasProp("stage") ? r.stage : "<sem stage>"
Check "focus_bogus_no_paste", pasteHits = 0, pasteHits
Check "focus_bogus_file_kept", r.HasProp("filePath") && FileExist(r.filePath) != "", r.HasProp("filePath") ? r.filePath : "<sem filePath>"
Check "focus_bogus_clipboard_kept", A_Clipboard = focusText, A_Clipboard

; --- the window guard itself (used immediately before Ctrl+V) ---
FocusTarget()
Check "guard_active_true", PromptAttachment_TargetStillActive(targetHwnd) ? true : false, ""
WinActivate "ahk_id " altHwnd
Sleep 100
Check "guard_inactive_false", !PromptAttachment_TargetStillActive(targetHwnd), ""
FocusTarget()

; --- restore decision (ownership proof by clipboard sequence) ---
unitText := "backup da unidade de restauracao"
A_Clipboard := unitText
Sleep 100
uSaved := ClipboardAll()
uSeqBefore := DllCall("GetClipboardSequenceNumber", "UInt")
Check "restore_untouched_restores", PromptAttachment_RestoreClipboard(uSaved, uSeqBefore, 0) = "restored" && A_Clipboard = unitText, A_Clipboard

A_Clipboard := unitText
Sleep 100
uSaved := ClipboardAll()
uSeqBefore := DllCall("GetClipboardSequenceNumber", "UInt")
A_Clipboard := "conteudo de outro aplicativo"
Sleep 100
uResult := PromptAttachment_RestoreClipboard(uSaved, uSeqBefore, 0)
Check "restore_external_kept", uResult = "skipped" && A_Clipboard = "conteudo de outro aplicativo", uResult . "|" . A_Clipboard

A_Clipboard := unitText
Sleep 100
uSaved := ClipboardAll()
uSeqBefore := DllCall("GetClipboardSequenceNumber", "UInt")
uOwned := PromptAttachment_SetClipboardText("C:\caminho\da\unidade.md", 0, &uAfterWrite)
Check "restore_owned_token", uOwned != 0 && uAfterWrite = uOwned, uOwned . "|" . uAfterWrite
uResult := PromptAttachment_RestoreClipboard(uSaved, uSeqBefore, uOwned)
Check "restore_owned_restores", uResult = "restored" && A_Clipboard = unitText, uResult . "|" . A_Clipboard

A_Clipboard := unitText
Sleep 100
uSaved := ClipboardAll()
uSeqBefore := DllCall("GetClipboardSequenceNumber", "UInt")
uOwned := PromptAttachment_SetClipboardText("C:\caminho\da\unidade.md", 0, &uAfterWrite)
A_Clipboard := "conteudo externo sobre a escrita"
Sleep 100
uResult := PromptAttachment_RestoreClipboard(uSaved, uSeqBefore, uOwned)
Check "restore_owned_external_kept", uResult = "skipped" && A_Clipboard = "conteudo externo sobre a escrita", uResult . "|" . A_Clipboard

; clipboard emptied by us, the write failed, nothing external appeared: restore
A_Clipboard := unitText
Sleep 100
uSaved := ClipboardAll()
uSeqBefore := DllCall("GetClipboardSequenceNumber", "UInt")
if PromptAttachment_OpenClipboard(A_ScriptHwnd) {
    DllCall("EmptyClipboard")
    DllCall("CloseClipboard")
}
uAfterWrite := DllCall("GetClipboardSequenceNumber", "UInt")
uResult := PromptAttachment_RestoreClipboard(uSaved, uSeqBefore, 0, uAfterWrite)
Check "restore_emptied_fail_restores", uResult = "restored" && A_Clipboard = unitText, uResult . "|" . A_Clipboard

; clipboard emptied by us, the write failed, an external app took over: preserve
A_Clipboard := unitText
Sleep 100
uSaved := ClipboardAll()
uSeqBefore := DllCall("GetClipboardSequenceNumber", "UInt")
if PromptAttachment_OpenClipboard(A_ScriptHwnd) {
    DllCall("EmptyClipboard")
    DllCall("CloseClipboard")
}
uAfterWrite := DllCall("GetClipboardSequenceNumber", "UInt")
A_Clipboard := "conteudo externo depois do esvaziamento"
Sleep 100
uResult := PromptAttachment_RestoreClipboard(uSaved, uSeqBefore, 0, uAfterWrite)
Check "restore_emptied_external_kept", uResult = "skipped" && A_Clipboard = "conteudo externo depois do esvaziamento", uResult . "|" . A_Clipboard

; --- external clipboard update while waiting after the paste ---
injText := "texto durante a espera"
injectText := "conteudo externo durante a espera"
A_Clipboard := injText
Sleep 100
before := CountFiles(promptsDir)
res := AttachFresh(promptsDir, 250, injectText)
Check "external_inject_status", res.status = "ok", res.status
Check "external_inject_fired", injectExternalOnPaste = "", injectExternalOnPaste
Check "external_inject_paste_text", pasteText != "" && pasteText = res.filePath, pasteText
Check "external_inject_warning", res.HasProp("warning") && InStr(res.warning, "outro aplicativo"), res.HasProp("warning") ? res.warning : ""
Check "external_inject_clipboard_preserved", A_Clipboard = injectText, A_Clipboard
Check "external_inject_file_kept", res.HasProp("filePath") && FileExist(res.filePath) != "", res.HasProp("filePath") ? res.filePath : "<sem filePath>"

; --- explicit target hwnd (the active window) -> paste delivered ---
explicitText := "alvo explicito"
A_Clipboard := explicitText
Sleep 100
pasteHits := 0
pasteText := ""
pasteHadDrop := false
FocusTarget()
r := PromptAttachment_Attach(promptsDir, 300, targetHwnd)
Check "explicit_target_status", r.status = "ok", r.status
Check "explicit_target_paste", pasteHits >= 1, pasteHits
Check "explicit_target_paste_text", pasteText = r.filePath, pasteText
Check "explicit_target_no_filedrop", !pasteHadDrop, pasteHadDrop
Check "explicit_target_file", r.HasProp("filePath") && FileExist(r.filePath) != "", r.HasProp("filePath") ? r.filePath : "<sem filePath>"
Check "explicit_target_clipboard", A_Clipboard = explicitText, A_Clipboard

; --- final restore of the user clipboard ---
A_Clipboard := userClip
Sleep 150
Check "user_clipboard_restored", A_Clipboard = initialText, A_Clipboard

Result "DONE;" passCount ";" failCount
g.Destroy()
alt.Destroy()
ExitApp failCount > 0 ? 1 : 0
