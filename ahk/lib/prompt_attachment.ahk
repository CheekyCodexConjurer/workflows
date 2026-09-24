; PromptAttachment: transforma o texto atual do clipboard em um .md local e
; coloca SOMENTE o caminho absoluto do arquivo no clipboard como texto puro
; (CF_UNICODETEXT), seguido de Ctrl+V; o usuario escreve o contexto a mao e o
; atalho so insere o caminho. A janela de destino e conferida antes da
; preparacao do clipboard e de novo imediatamente antes do paste: se o foco
; mudar, a colagem e cancelada sem roubar foco e o arquivo permanece. O
; clipboard original so volta com COMPROVACAO de que o conteudo atual ainda e o
; nosso (sequencia lida no caminho de sucesso da escrita); alteracoes externas
; sao preservadas. Os arquivos ficam em .local/prompts/; sem banco, index ou
; metadata.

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
    seqOwned := 0
    seqAfterWrite := 0
    try {
        if !targetHwnd
            targetHwnd := WinExist("A")
        text := PromptAttachment_ClipboardText()
        if (text = "")
            return { status: "notext" }
        saved := ClipboardAll()
        seqBeforeSet := DllCall("GetClipboardSequenceNumber", "UInt")
        filePath := PromptAttachment_SaveText(text, promptsDir)
        if !PromptAttachment_TargetStillActive(targetHwnd) {
            result := { status: "focus_changed", stage: "before_prepare", filePath: filePath, fileName: PromptAttachment_FileName(filePath) }
            PromptAttachment_NoteRestore(result, PromptAttachment_RestoreClipboard(saved, seqBeforeSet, 0))
            return result
        }
        ; seqOwned e a UNICA prova de propriedade e so existe quando o
        ; SetClipboardData gravou de fato (o finally da escrita nao pode marcar
        ; conteudo alheio como nosso); seqAfterWrite registra ate onde a
        ; operacao chegou quando a escrita falha.
        seqOwned := PromptAttachment_SetClipboardText(filePath, 0, &seqAfterWrite)
        if !PromptAttachment_TargetStillActive(targetHwnd) {
            result := { status: "focus_changed", stage: "before_paste", filePath: filePath, fileName: PromptAttachment_FileName(filePath) }
            PromptAttachment_NoteRestore(result, PromptAttachment_RestoreClipboard(saved, seqBeforeSet, seqOwned))
            return result
        }
        Send "^v"
        Sleep delayMs
        result := { status: "ok", filePath: filePath, fileName: PromptAttachment_FileName(filePath) }
        PromptAttachment_NoteRestore(result, PromptAttachment_RestoreClipboard(saved, seqBeforeSet, seqOwned))
        return result
    }
    catch as err {
        result := { status: "error", error: err.Message }
        if (filePath != "") {
            result.filePath := filePath
            result.fileName := PromptAttachment_FileName(filePath)
        }
        PromptAttachment_NoteRestore(result, PromptAttachment_RestoreClipboard(saved, seqBeforeSet, seqOwned, seqAfterWrite))
        return result
    }
    finally {
        busy := false
        Critical "Off"
    }
}

; Confere se a janela de destino continua ativa. Chamada duas vezes no fluxo:
; antes da preparacao do clipboard (stage "before_prepare") e imediatamente
; antes do Ctrl+V (stage "before_paste"), porque a preparacao pode demorar.
PromptAttachment_TargetStillActive(targetHwnd) {
    return targetHwnd && WinActive("ahk_id " targetHwnd)
}

; Restaura o clipboard salvo apenas com prova de que o conteudo atual ainda
; pertence a operacao:
;   seqOwned != 0      escrita nossa concluida -> restaura se a sequencia nao
;                      mudou desde entao;
;   seqAfterWrite != 0 o clipboard chegou a ser esvaziado por nos e a escrita
;                      falhou -> restaura se nada externo apareceu depois;
;   ambos 0            nada foi tocado -> restaura se nada mudou desde o backup.
; Qualquer outra sequencia significa que outro aplicativo assumiu o clipboard:
; o conteudo externo e preservado e a restauracao e reportada como "skipped".
PromptAttachment_RestoreClipboard(saved, seqBeforeSet, seqOwned, seqAfterWrite := 0) {
    if (saved = "")
        return "skipped"
    current := DllCall("GetClipboardSequenceNumber", "UInt")
    if (seqOwned != 0) {
        if (current != seqOwned)
            return "skipped"
    } else if (seqAfterWrite != 0) {
        if (current != seqAfterWrite)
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
    try {
        file.Write(text)
    }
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

; Grava o caminho como texto puro (CF_UNICODETEXT) e devolve a sequencia do
; clipboard lida logo apos a escrita fechar; em falha sempre lanca e
; seqAfterWrite recebe a sequencia observada (0 quando o clipboard nem chegou a
; ser aberto/esvaziado). Sem CF_HDROP: o usuario cola apenas o caminho.
PromptAttachment_SetClipboardText(text, ownerHwnd := 0, &seqAfterWrite := 0) {
    seqAfterWrite := 0
    if !ownerHwnd
        ownerHwnd := A_ScriptHwnd
    hMem := DllCall("GlobalAlloc", "uint", 0x42, "uptr", StrPut(text, "UTF-16") * 2, "ptr")
    if !hMem
        throw Error("GlobalAlloc falhou")
    pMem := DllCall("GlobalLock", "ptr", hMem, "ptr")
    if !pMem {
        DllCall("GlobalFree", "ptr", hMem)
        throw Error("GlobalLock falhou")
    }
    StrPut(text, pMem, "UTF-16")
    DllCall("GlobalUnlock", "ptr", hMem)

    if !PromptAttachment_OpenClipboard(ownerHwnd) {
        DllCall("GlobalFree", "ptr", hMem)
        throw Error("OpenClipboard falhou")
    }
    ok := 0
    try {
        DllCall("EmptyClipboard")
        ok := DllCall("SetClipboardData", "uint", 13, "ptr", hMem, "ptr")
    }
    finally {
        DllCall("CloseClipboard")
        seqAfterWrite := DllCall("GetClipboardSequenceNumber", "UInt")
    }
    if !ok {
        DllCall("GlobalFree", "ptr", hMem)
        throw Error("SetClipboardData falhou")
    }
    return seqAfterWrite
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
