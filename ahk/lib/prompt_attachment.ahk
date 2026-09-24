; PromptAttachment: transforma o texto atual do clipboard em um .md local e o
; entrega como FileDrop (CF_HDROP) para a janela de destino capturada no inicio.
; O clipboard original so volta quando a sequencia do clipboard prova que o
; conteudo atual ainda e o nosso; alteracoes externas sao preservadas. Sem
; ativar janelas: se o foco mudar antes do paste, nada e colado e o arquivo fica.
; Os arquivos ficam em .local/prompts/; sem banco, index ou metadata.

PromptAttachment_Attach(promptsDir, delayMs := 300, targetHwnd := 0) {
    static busy := false
    if busy
        return { status: "busy" }
    busy := true
    ; Critical "On" serializa apenas as threads deste script (protecao de
    ; reentrada); nao impede outros aplicativos de alterar o clipboard: a
    ; propriedade do conteudo e verificada por GetClipboardSequenceNumber.
    Critical "On"
    saved := ""
    filePath := ""
    seqBeforeSet := 0
    seqAfterSet := 0
    try {
        if !targetHwnd
            targetHwnd := WinExist("A")
        text := PromptAttachment_ClipboardText()
        if (text = "")
            return { status: "notext" }
        saved := ClipboardAll()
        seqBeforeSet := DllCall("GetClipboardSequenceNumber", "UInt")
        filePath := PromptAttachment_SaveText(text, promptsDir)
        if (!targetHwnd || !WinActive("ahk_id " targetHwnd)) {
            result := { status: "focus_changed", filePath: filePath, fileName: PromptAttachment_FileName(filePath) }
            PromptAttachment_NoteRestore(result, PromptAttachment_RestoreClipboard(saved, seqBeforeSet, 0))
            return result
        }
        try
            PromptAttachment_SetClipboardFileDrop(filePath)
        finally
            seqAfterSet := DllCall("GetClipboardSequenceNumber", "UInt")
        Send "^v"
        Sleep delayMs
        result := { status: "ok", filePath: filePath, fileName: PromptAttachment_FileName(filePath) }
        PromptAttachment_NoteRestore(result, PromptAttachment_RestoreClipboard(saved, seqBeforeSet, seqAfterSet))
        return result
    }
    catch as err {
        result := { status: "error", error: err.Message }
        if (filePath != "") {
            result.filePath := filePath
            result.fileName := PromptAttachment_FileName(filePath)
        }
        PromptAttachment_NoteRestore(result, PromptAttachment_RestoreClipboard(saved, seqBeforeSet, seqAfterSet))
        return result
    }
    finally {
        busy := false
        Critical "Off"
    }
}

; Restaura o clipboard salvo apenas quando a sequencia prova que o conteudo
; atual ainda e o nosso (seqAfterSet) ou que nada mudou desde o backup quando
; nunca setamos (seqBeforeSet). Retorna "restored", "skipped" (um aplicativo
; externo assumiu o clipboard e ele foi preservado) ou "failed".
PromptAttachment_RestoreClipboard(saved, seqBeforeSet, seqAfterSet) {
    if (saved = "")
        return "skipped"
    current := DllCall("GetClipboardSequenceNumber", "UInt")
    if (seqAfterSet != 0) {
        if (current != seqAfterSet)
            return "skipped"
    } else if (seqBeforeSet != 0 && current != seqBeforeSet) {
        return "skipped"
    }
    try {
        A_Clipboard := saved
        return "restored"
    }
    return "failed"
}

PromptAttachment_NoteRestore(result, restore) {
    if (restore = "skipped")
        result.warning := "Clipboard alterado por outro aplicativo; original nao restaurado"
    else if (restore = "failed")
        result.warning := "Clipboard original nao restaurado"
    return result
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
