; PromptAttachment: transforma o texto atual do clipboard em um .md local e o
; entrega como FileDrop (CF_HDROP) para a janela ativa, restaurando o clipboard
; original. Os arquivos ficam em .local/prompts/; sem banco, index ou metadata.

PromptAttachment_Attach(promptsDir, restoreDelayMs := 300) {
    static busy := false
    if busy
        return { status: "busy" }
    busy := true
    Critical "On"
    saved := ""
    try {
        text := PromptAttachment_ClipboardText()
        if (text = "")
            return { status: "notext" }
        saved := ClipboardAll()
        filePath := PromptAttachment_SaveText(text, promptsDir)
        PromptAttachment_SetClipboardFileDrop(filePath)
        Send "^v"
        Sleep restoreDelayMs
        restored := true
        try
            A_Clipboard := saved
        catch
            restored := false
        if !restored
            return { status: "ok", filePath: filePath, fileName: PromptAttachment_FileName(filePath), warning: "Clipboard original nao restaurado" }
        saved := ""
        return { status: "ok", filePath: filePath, fileName: PromptAttachment_FileName(filePath) }
    }
    catch as err {
        if (saved != "") {
            try
                A_Clipboard := saved
        }
        return { status: "error", error: err.Message }
    }
    finally {
        busy := false
        Critical "Off"
    }
}

PromptAttachment_ClipboardText() {
    hasUnicode := DllCall("IsClipboardFormatAvailable", "uint", 13)
    hasAnsi := DllCall("IsClipboardFormatAvailable", "uint", 1)
    if !(hasUnicode || hasAnsi)
        return ""
    text := A_Clipboard
    return (Trim(text) = "") ? "" : text
}

PromptAttachment_SaveText(text, promptsDir) {
    DirCreate promptsDir
    promptsDir := PromptAttachment_NormalizePath(promptsDir)
    filePath := PromptAttachment_UniquePromptPath(promptsDir)
    file := FileOpen(filePath, "w", "UTF-8-RAW")
    try
        file.Write(text)
    catch as err {
        file.Close()
        try FileDelete filePath
        throw err
    }
    file.Close()
    return filePath
}

PromptAttachment_NormalizePath(path) {
    buf := Buffer(65536, 0)
    len := DllCall("GetFullPathNameW", "wstr", path, "uint", 32768, "ptr", buf, "ptr", 0, "uint")
    if (!len || len >= 32768)
        return path
    return StrGet(buf, "UTF-16")
}

PromptAttachment_UniquePromptPath(promptsDir) {
    stamp := FormatTime(A_Now, "yyyy-MM-dd_HH-mm-ss") . "-" . Format("{:03}", PromptAttachment_LocalMilliseconds())
    filePath := promptsDir . "\" . stamp . ".md"
    suffix := 1
    while FileExist(filePath) {
        suffix += 1
        filePath := promptsDir . "\" . stamp . "-" . suffix . ".md"
    }
    return filePath
}

PromptAttachment_LocalMilliseconds() {
    st := Buffer(16, 0)
    DllCall("GetLocalTime", "ptr", st)
    return NumGet(st, 14, "ushort")
}

PromptAttachment_SetClipboardFileDrop(filePath, ownerHwnd := 0) {
    if !ownerHwnd
        ownerHwnd := A_ScriptHwnd
    size := 20 + StrPut(filePath, "UTF-16") * 2 + 2
    hMem := DllCall("GlobalAlloc", "uint", 0x42, "uptr", size, "ptr")
    if !hMem
        throw Error("GlobalAlloc falhou")
    pMem := DllCall("GlobalLock", "ptr", hMem, "ptr")
    if !pMem {
        DllCall("GlobalFree", "ptr", hMem)
        throw Error("GlobalLock falhou")
    }
    NumPut("uint", 20, "int", 0, "int", 0, "int", 0, "int", 1, pMem)
    StrPut(filePath, pMem + 20, "UTF-16")
    DllCall("GlobalUnlock", "ptr", hMem)

    if !PromptAttachment_OpenClipboard(ownerHwnd) {
        DllCall("GlobalFree", "ptr", hMem)
        throw Error("OpenClipboard falhou")
    }
    DllCall("EmptyClipboard")
    ok := DllCall("SetClipboardData", "uint", 15, "ptr", hMem, "ptr")
    DllCall("CloseClipboard")
    if !ok {
        DllCall("GlobalFree", "ptr", hMem)
        throw Error("SetClipboardData falhou")
    }
}

PromptAttachment_OpenClipboard(ownerHwnd) {
    Loop 10 {
        if DllCall("OpenClipboard", "ptr", ownerHwnd)
            return true
        Sleep 20
    }
    return false
}

PromptAttachment_FileName(filePath) {
    SplitPath filePath, &name
    return name
}
