#Requires AutoHotkey v2.0
#SingleInstance Off
; Driver do atalho real Ctrl+CapsLock+V. Modos:
;   broker: alvo proprio (Gui) que le o CF_HDROP recebido; roda com ScrollLock
;           off e on e limpa os arquivos de teste.
;   live:   envia o atalho para a janela indicada e preserva o arquivo criado.
SetWorkingDir A_ScriptDir
global resultsFile := A_Args.Length >= 1 ? A_Args[1] : A_ScriptDir "\driver_results.txt"
global mode := A_Args.Length >= 2 ? A_Args[2] : "broker"
global liveTitle := A_Args.Length >= 3 ? A_Args[3] : ""
global deleteAfter := mode = "broker"
global promptsDir := A_ScriptDir . "\..\..\.local\prompts"
global passCount := 0
global failCount := 0
global targetHwnd := 0
global pasteHits := 0
global dropPath := ""
global dropCount := 0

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

ReadFileDrop(&count) {
    count := 0
    if !DllCall("IsClipboardFormatAvailable", "uint", 15)
        return ""
    if !DllCall("OpenClipboard", "ptr", 0)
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

HandleKey(wParam, lParam, msg, hwnd) {
    global pasteHits, dropPath, dropCount
    try {
        if (wParam = 0x56) {
            if GetKeyState("Ctrl") {
                pasteHits += 1
                dropPath := ReadFileDrop(&dropCount)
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
    SendEvent "{Ctrl down}"
    Sleep 150
    SendEvent "{CapsLock down}"
    Sleep 150
    SendEvent "{v down}{v up}"
}

ReleaseHotkey() {
    SendEvent "{CapsLock up}"
    Sleep 150
    SendEvent "{Ctrl up}"
}

RunFlow(tag, restoreScroll, keepFile) {
    global targetHwnd, pasteHits, dropPath, dropCount, promptsDir, mode, deleteAfter
    marker := "workflows-attachment-test-" . FormatTime(A_Now, "yyyyMMddHHmmss") . "-" . Random(100000, 999999)
    A_Clipboard := marker
    Sleep 120
    capsBefore := GetKeyState("CapsLock", "T") ? 1 : 0
    before := SnapshotFiles()
    pasteHits := 0
    dropPath := ""
    dropCount := 0
    if targetHwnd {
        Loop 20 {
            WinActivate "ahk_id " targetHwnd
            Sleep 50
            if WinActive("ahk_id " targetHwnd)
                break
        }
    }
    SendHotkey()
    filePath := ""
    deadline := A_TickCount + 4000
    Loop {
        filePath := FindPromptWithMarker(marker, before)
        if (filePath != "")
            break
        if (A_TickCount > deadline)
            break
        Sleep 50
    }
    if (mode = "broker") {
        dropDeadline := A_TickCount + 2000
        while (dropPath = "" && A_TickCount < dropDeadline)
            Sleep 50
    }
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
        Check tag . "_paste_received", pasteHits >= 1, pasteHits
        Check tag . "_drop_path", filePath != "" && dropPath = filePath && dropCount = 1, dropPath . " count=" . dropCount
    }
    Check tag . "_scroll_state", (restoreScroll = "" || (GetKeyState("ScrollLock", "T") ? "On" : "Off") = restoreScroll), GetKeyState("ScrollLock", "T") ? "On" : "Off"
    return filePath
}

global userClip := ""
scrollOriginal := GetKeyState("ScrollLock", "T") ? "On" : "Off"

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
        RunFlow "off", "Off", false
        SetScrollLockState "On"
        Sleep 200
        RunFlow "on", "On", false
        SetScrollLockState scrollOriginal

        SetCapsLockState "Off"
        Sleep 250
        capsStart := GetKeyState("CapsLock", "T") ? 1 : 0
        SendEvent "{CapsLock down}{CapsLock up}"
        Sleep 450
        capsEnd := GetKeyState("CapsLock", "T") ? 1 : 0
        Check "capslock_alone_toggles", capsStart = 0 && capsEnd = 1, capsStart . "->" . capsEnd
        SetCapsLockState "Off"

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

if (userClip != "")
    A_Clipboard := userClip
Sleep 150
Result "DONE;" passCount ";" failCount
ExitApp failCount > 0 ? 1 : 0
