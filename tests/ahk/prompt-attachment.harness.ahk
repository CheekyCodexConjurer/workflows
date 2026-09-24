#Requires AutoHotkey v2.0
#SingleInstance Off
; Harness deterministico do prompt attachment: valida a lib (arquivo, FileDrop,
; clipboard, reentrada) sem depender dos aplicativos. Saida em linhas CHECK;.
#Include ..\..\ahk\lib\prompt_attachment.ahk

SetWorkingDir A_ScriptDir
global resultsFile := A_Args.Length >= 1 ? A_Args[1] : A_ScriptDir "\harness_results.txt"
global workDir := A_Args.Length >= 2 ? A_Args[2] : A_ScriptDir "\harness_work"
global passCount := 0
global failCount := 0
global targetHwnd := 0
global pasteHits := 0
global vKeydowns := 0
global dropPath := ""
global dropCount := 0
global reentryStatus := ""
global reentryPath := ""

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

ReadFileDrop(&count) {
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

GlobalFromString(s) {
    h := DllCall("GlobalAlloc", "uint", 0x42, "uptr", StrPut(s, "UTF-16") * 2, "ptr")
    p := DllCall("GlobalLock", "ptr", h, "ptr")
    StrPut(s, p, "UTF-16")
    DllCall("GlobalUnlock", "ptr", h)
    return h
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

HandleKey(wParam, lParam, msg, hwnd) {
    global pasteHits, vKeydowns, dropPath, dropCount
    if (wParam = 0x56) {
        vKeydowns += 1
        if GetKeyState("Ctrl") {
            pasteHits += 1
            dropPath := ReadFileDrop(&dropCount)
        }
        return 1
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

AttachFresh(promptsDir, delay) {
    global pasteHits, dropPath, dropCount
    pasteHits := 0
    dropPath := ""
    dropCount := 0
    FocusTarget()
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
FocusTarget()
OnMessage(0x100, HandleKey)
SendMode "Input"

promptsDir := workDir . "\prompts"

; --- basic ---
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
Check "basic_drop_path", dropPath = res.filePath && dropCount = 1, dropPath . " count=" . dropCount
Check "basic_clipboard_restored", A_Clipboard = text, A_Clipboard
Check "basic_file_persists", FileExist(res.filePath) != "", res.filePath
FileStamp "basic", res.filePath

; --- unicode ---
utext := "Ação — café, coração; 漢字; Ω; 🚀 PT-BR"
A_Clipboard := utext
Sleep 100
WriteExpected "unicode", utext, workDir
res := AttachFresh(promptsDir, 300)
Check "unicode_status", res.status = "ok", res.status
Check "unicode_clipboard_restored", A_Clipboard = utext, A_Clipboard
FileStamp "unicode", res.filePath

; --- multiline CRLF ---
ctext := "linha1`r`nlinha2`r`nlinha3`r`n"
A_Clipboard := ctext
Sleep 100
WriteExpected "crlf", ctext, workDir
res := AttachFresh(promptsDir, 300)
Check "crlf_status", res.status = "ok", res.status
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

; --- no text: file drop only ---
dropSrc := workDir . "\drop-source.md"
FileAppend "origem", dropSrc, "UTF-8-RAW"
PromptAttachment_SetClipboardFileDrop(dropSrc)
Sleep 100
before := CountFiles(promptsDir)
r := AttachFresh(promptsDir, 120)
Check "notext_hdrop_status", r.status = "notext", r.status
Check "notext_hdrop_no_file", CountFiles(promptsDir) = before, ""
Check "notext_hdrop_clipboard_kept", ReadFileDrop(&dropCount) = dropSrc && dropCount = 1, dropPath
Check "notext_hdrop_no_paste", pasteHits = 0, pasteHits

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

; --- failure before paste keeps clipboard ---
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

; --- focus changed: explicit target that is not the active window -> no paste ---
other := Gui("+AlwaysOnTop")
other.Move(420, 220)
other.Show("w220 h60 NoActivate")
wrongHwnd := other.Hwnd
focusText := "foco mudou"
A_Clipboard := focusText
Sleep 100
before := CountFiles(promptsDir)
pasteHits := 0
dropPath := ""
dropCount := 0
FocusTarget()
r := PromptAttachment_Attach(promptsDir, 120, wrongHwnd)
Check "focus_wrong_status", r.status = "focus_changed", r.status
Check "focus_wrong_no_paste", pasteHits = 0, pasteHits
Check "focus_wrong_file_kept", r.HasProp("filePath") && FileExist(r.filePath) != "", r.HasProp("filePath") ? r.filePath : "<sem filePath>"
Check "focus_wrong_file_created", CountFiles(promptsDir) - before = 1, CountFiles(promptsDir)
Check "focus_wrong_clipboard_text", A_Clipboard = focusText, A_Clipboard
focusDropCount := 0
ReadFileDrop(&focusDropCount)
Check "focus_wrong_no_drop", focusDropCount = 0, focusDropCount
other.Destroy()

; --- focus changed: bogus hwnd -> no paste, file kept, clipboard intact ---
A_Clipboard := focusText
Sleep 100
before := CountFiles(promptsDir)
pasteHits := 0
dropPath := ""
dropCount := 0
FocusTarget()
r := PromptAttachment_Attach(promptsDir, 120, 123456789)
Check "focus_bogus_status", r.status = "focus_changed", r.status
Check "focus_bogus_no_paste", pasteHits = 0, pasteHits
Check "focus_bogus_file_kept", r.HasProp("filePath") && FileExist(r.filePath) != "", r.HasProp("filePath") ? r.filePath : "<sem filePath>"
Check "focus_bogus_clipboard_kept", A_Clipboard = focusText, A_Clipboard

; --- explicit target hwnd (the active window) -> paste delivered ---
explicitText := "alvo explicito"
A_Clipboard := explicitText
Sleep 100
pasteHits := 0
dropPath := ""
dropCount := 0
FocusTarget()
r := PromptAttachment_Attach(promptsDir, 300, targetHwnd)
Check "explicit_target_status", r.status = "ok", r.status
Check "explicit_target_paste", pasteHits >= 1, pasteHits
Check "explicit_target_drop", r.status = "ok" && dropPath = r.filePath && dropCount = 1, dropPath . " count=" . dropCount
Check "explicit_target_file", r.HasProp("filePath") && FileExist(r.filePath) != "", r.HasProp("filePath") ? r.filePath : "<sem filePath>"
Check "explicit_target_clipboard", A_Clipboard = explicitText, A_Clipboard

; --- final restore of the user clipboard ---
A_Clipboard := userClip
Sleep 150
Check "user_clipboard_restored", A_Clipboard = initialText, A_Clipboard

Result "DONE;" passCount ";" failCount
g.Destroy()
ExitApp failCount > 0 ? 1 : 0
