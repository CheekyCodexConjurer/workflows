#Requires AutoHotkey v2.0
#SingleInstance Off
; Driver do atalho real Ctrl+CapsLock+V. Modos:
;   broker: alvo proprio (Gui) que observa o TEXTO colado no clipboard (o
;           caminho absoluto do .md, sem CF_HDROP); roda com ScrollLock off e
;           on, cobre a atualizacao externa do clipboard durante a espera
;           pos-paste do pad e limpa os arquivos de teste.
;   live:   envia o atalho para a janela indicada e preserva o arquivo criado.
; O pad cancela a colagem quando o foco muda, e a maquina tem janelas externas
; que roubam o primeiro plano: os fluxos reais tentam de novo (ate 3 vezes) e
; registram NOTE;RETRY quando isso acontece.
; Argumentos: resultsFile, mode, liveTitle, [promptsDir], [tecla do atalho].
; Os dois ultimos existem para validar o driver contra um pad temporario fora
; da suite; sem eles o pad do repositorio e a tecla "v".
SetWorkingDir A_ScriptDir
global resultsFile := A_Args.Length >= 1 ? A_Args[1] : A_ScriptDir "\driver_results.txt"
global mode := A_Args.Length >= 2 ? A_Args[2] : "broker"
global liveTitle := A_Args.Length >= 3 ? A_Args[3] : ""
global promptsDir := A_Args.Length >= 4 && A_Args[4] != "" ? A_Args[4] : A_ScriptDir . "\..\..\.local\prompts"
global hotkeyKey := A_Args.Length >= 5 && A_Args[5] != "" ? A_Args[5] : "v"
global deleteAfter := mode = "broker"
global passCount := 0
global failCount := 0
global targetHwnd := 0
global pasteHits := 0
global pasteText := ""
global pasteHadDrop := false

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

; Observa o ^v enviado pelo pad: registra o texto exato do clipboard e se o
; formato FileDrop (15) estava presente (nao deve estar).
HandleKey(wParam, lParam, msg, hwnd) {
    global pasteHits, pasteText, pasteHadDrop
    try {
        if (wParam = 0x56) {
            if GetKeyState("Ctrl") {
                pasteHits += 1
                pasteText := A_Clipboard
                pasteHadDrop := DllCall("IsClipboardFormatAvailable", "uint", 15) ? true : false
            }
            return 1
        }
    } catch {
        return 0
    }
    return 0
}

SnapshotFiles() {
    global promptsDir
    files := Map()
    if !DirExist(promptsDir)
        return files
    Loop Files, promptsDir "\*.md"
        files[A_LoopFileFullPath] := true
    return files
}

FindPromptWithMarker(marker, before) {
    global promptsDir
    if !DirExist(promptsDir)
        return ""
    found := ""
    Loop Files, promptsDir "\*.md" {
        if before.Has(A_LoopFileFullPath)
            continue
        try content := FileRead(A_LoopFileFullPath, "UTF-8")
        catch
            continue
        if InStr(content, marker) {
            found := A_LoopFileFullPath
            break
        }
    }
    return found
}

WaitClipboardRestored(text, timeoutMs) {
    deadline := A_TickCount + timeoutMs
    while (A_TickCount < deadline) {
        if (A_Clipboard = text)
            return true
        Sleep 50
    }
    return A_Clipboard = text
}

SendHotkey() {
    global hotkeyKey
    SendEvent "{Ctrl down}"
    Sleep 150
    SendEvent "{CapsLock down}"
    Sleep 150
    SendEvent "{" . hotkeyKey . " down}{" . hotkeyKey . " up}"
}

ReleaseHotkey() {
    SendEvent "{CapsLock up}"
    Sleep 150
    SendEvent "{Ctrl up}"
}

ActivateTarget() {
    global targetHwnd
    if !targetHwnd
        return
    Loop 20 {
        WinActivate "ahk_id " targetHwnd
        Sleep 50
        if WinActive("ahk_id " targetHwnd)
            return
    }
}

; Aguarda o pad publicar o caminho no clipboard (prova de que a colagem foi
; preparada como TEXTO puro) e conclui quando o alvo ja existe.
WaitPathOnClipboard(filePath, timeoutMs) {
    deadline := A_TickCount + timeoutMs
    while (A_TickCount < deadline) {
        if (filePath != "" && A_Clipboard = filePath)
            return true
        Sleep 10
    }
    return false
}

RunFlowAttempt(tag, restoreScroll, keepFile) {
    global targetHwnd, pasteHits, pasteText, pasteHadDrop, promptsDir, mode, deleteAfter
    marker := "workflows-attachment-test-" . FormatTime(A_Now, "yyyyMMddHHmmss") . "-" . Random(100000, 999999)
    A_Clipboard := marker
    Sleep 120
    capsBefore := GetKeyState("CapsLock", "T") ? 1 : 0
    before := SnapshotFiles()
    pasteHits := 0
    pasteText := ""
    pasteHadDrop := false
    ActivateTarget()
    SendHotkey()
    filePath := ""
    deadline := A_TickCount + 4000
    while (filePath = "" && A_TickCount < deadline) {
        filePath := FindPromptWithMarker(marker, before)
        if (filePath = "")
            Sleep 10
    }
    pathSeen := false
    if (mode = "broker" && filePath != "")
        pathSeen := WaitPathOnClipboard(filePath, 1500)
    Sleep 400
    ReleaseHotkey()
    Sleep 200
    restored := WaitClipboardRestored(marker, 2500)
    capsAfter := GetKeyState("CapsLock", "T") ? 1 : 0

    Check tag . "_file_created", filePath != "", marker
    if (filePath != "") {
        Result "FILE;" tag ";" filePath
        try content := FileRead(filePath, "UTF-8")
        catch
            content := "<read-failed>"
        Check tag . "_content", content = marker, ""
        if deleteAfter && !keepFile
            FileDelete filePath
        else
            Check tag . "_file_kept", FileExist(filePath) != "", filePath
    }
    Check tag . "_clipboard_restored", restored, A_Clipboard
    Check tag . "_caps_unchanged", capsBefore = capsAfter, capsBefore . "->" . capsAfter
    if (mode = "broker") {
        Check tag . "_path_seen", pathSeen, filePath
        Check tag . "_paste_received", pasteHits >= 1, pasteHits
        Check tag . "_paste_text", filePath != "" && pasteText = filePath, pasteText
        Check tag . "_no_filedrop", !pasteHadDrop, pasteHadDrop
    }
    Check tag . "_scroll_state", (restoreScroll = "" || (GetKeyState("ScrollLock", "T") ? "On" : "Off") = restoreScroll), GetKeyState("ScrollLock", "T") ? "On" : "Off"
    pasteOk := mode != "broker" || (filePath != "" && pasteText = filePath)
    return { filePath: filePath, pasteOk: pasteOk }
}

; Repete o fluxo quando o pad cancelou a colagem porque outra janela roubou o
; primeiro plano (ruido do desktop, nao regressao do pad). O resultado final
; fica valendo: as linhas CHECK repetidas sao sobrescritas pela ultima tentativa.
RunFlow(tag, restoreScroll, keepFile) {
    global mode
    filePath := ""
    Loop 3 {
        attempt := RunFlowAttempt(tag, restoreScroll, keepFile)
        filePath := attempt.filePath
        if (mode != "broker" || attempt.pasteOk)
            return filePath
        Result "NOTE;RETRY;" tag ";colagem do caminho nao observada na tentativa " A_Index
        if (filePath != "") {
            try FileDelete filePath
            filePath := ""
        }
        Sleep 250
    }
    return filePath
}

; Atualizacao externa do clipboard durante a espera pos-paste do pad: o driver
; detecta o .md criado e o caminho publicado no clipboard (janela de 300 ms
; antes da restauracao) e entao troca o conteudo por um texto externo. O pad
; nao pode sobrescrever esse conteudo; o .md continua existindo.
RunExternalUpdateAttempt() {
    global pasteHits, pasteText, pasteHadDrop, deleteAfter
    marker := "workflows-external-update-" . FormatTime(A_Now, "yyyyMMddHHmmss") . "-" . Random(100000, 999999)
    externalText := "conteudo externo " . marker
    A_Clipboard := marker
    Sleep 120
    before := SnapshotFiles()
    pasteHits := 0
    pasteText := ""
    pasteHadDrop := false
    ActivateTarget()
    SendHotkey()

    filePath := ""
    sawPath := false
    deadline := A_TickCount + 4000
    Loop {
        if (filePath = "")
            filePath := FindPromptWithMarker(marker, before)
        else if (A_Clipboard = filePath) {
            sawPath := true
            break
        }
        if (A_TickCount > deadline)
            break
        Sleep 10
    }

    A_Clipboard := externalText
    Sleep 900
    ReleaseHotkey()
    Sleep 150

    Check "external_path_seen", sawPath, sawPath ? filePath : "<caminho do pad nao observado no clipboard>"
    Check "external_file_kept", filePath != "" && FileExist(filePath) != "", filePath
    if (filePath != "") {
        Result "FILE;external;" filePath
        try content := FileRead(filePath, "UTF-8")
        catch
            content := "<read-failed>"
        Check "external_file_content", content = marker, ""
        if deleteAfter
            FileDelete filePath
    }
    Check "external_clipboard_preserved", A_Clipboard = externalText, A_Clipboard
    return { filePath: filePath, sawPath: sawPath }
}

RunExternalUpdateFlow() {
    filePath := ""
    Loop 3 {
        ext := RunExternalUpdateAttempt()
        filePath := ext.filePath
        if ext.sawPath
            return
        Result "NOTE;RETRY;external;caminho do pad nao observado no clipboard na tentativa " A_Index
        if (filePath != "") {
            try FileDelete filePath
            filePath := ""
        }
        Sleep 250
    }
}

global userClip := ""
scrollOriginal := GetKeyState("ScrollLock", "T") ? "On" : "Off"
capsOriginal := GetKeyState("CapsLock", "T") ? "On" : "Off"

try {
    userClip := ClipboardAll()
    Result "START;mode=" mode
    if (mode = "broker") {
        g := Gui("+AlwaysOnTop")
        g.Show("w320 h80")
        g.Move(60, 60)
        targetHwnd := g.Hwnd
        OnMessage(0x100, HandleKey)
    }

    SendMode "Event"
    SendLevel 1
    SetKeyDelay 40, 40
    DirCreate promptsDir

    if (mode = "broker") {
        ; A maquina pode comecar com ScrollLock em qualquer estado; o fluxo
        ; "off" exige Off. Normalizamos aqui e restauramos o original no final.
        SetScrollLockState "Off"
        Sleep 200
        RunFlow "off", "Off", false

        SetScrollLockState "On"
        Sleep 200
        RunFlow "on", "On", false

        RunExternalUpdateFlow()

        SetScrollLockState scrollOriginal
        SetCapsLockState "Off"
        Sleep 250
        capsStart := GetKeyState("CapsLock", "T") ? 1 : 0
        SendEvent "{CapsLock down}{CapsLock up}"
        Sleep 450
        capsEnd := GetKeyState("CapsLock", "T") ? 1 : 0
        Check "capslock_alone_toggles", capsStart = 0 && capsEnd = 1, capsStart . "->" . capsEnd

        g.Destroy()
    } else {
        if (liveTitle = "") {
            Check "live_title", false, "sem titulo de janela"
        } else {
            activated := false
            Loop 20 {
                try WinActivate liveTitle
                Sleep 100
                if WinActive(liveTitle) {
                    activated := true
                    break
                }
            }
            Check "live_activated", activated, liveTitle
            if activated {
                Result "WINDOW;" WinGetTitle("A")
                RunFlow "live", scrollOriginal, true
            }
        }
    }
} catch as err {
    failCount += 1
    Result "ERROR;" err.Message ";" err.File ":" err.Line
}

; Restaura o estado original do teclado e o clipboard do usuario.
SetScrollLockState scrollOriginal
SetCapsLockState capsOriginal
Sleep 100
if (userClip != "")
    A_Clipboard := userClip
Sleep 150
Result "DONE;" passCount ";" failCount
ExitApp failCount > 0 ? 1 : 0
