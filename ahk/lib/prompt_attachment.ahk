; PromptAttachment: turns the current clipboard text into a local .md and puts
; ONLY the absolute file path on the clipboard as plain text
; (CF_UNICODETEXT), followed by Ctrl+V; the user writes the context by hand and
; the shortcut only inserts the path. The target window is checked before the
; clipboard preparation and again immediately before the paste: if the focus
; changes, the paste is canceled without stealing focus and the file remains.
; The original clipboard only comes back with PROOF that the current content is
; still ours (sequence read on the write success path); external changes are
; preserved. The files live in .local/prompts/; no database, index or
; metadata.

PromptAttachment_Attach(promptsDir, delayMs := 300, targetHwnd := 0) {
    static busy := false
    if busy
        return { status: "busy" }
    busy := true
    ; Critical "On" serializes only this script's threads (reentrancy
    ; protection); it does not stop other applications from changing the
    ; clipboard: content ownership is verified by GetClipboardSequenceNumber.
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
        ; seqOwned is the ONLY proof of ownership and exists only when
        ; SetClipboardData actually wrote (the write's finally cannot mark
        ; someone else's content as ours); seqAfterWrite records how far the
        ; operation got when the write fails.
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

; Checks whether the target window is still active. Called twice in the flow:
; before the clipboard preparation (stage "before_prepare") and immediately
; before Ctrl+V (stage "before_paste"), because the preparation can take time.
PromptAttachment_TargetStillActive(targetHwnd) {
    return targetHwnd && WinActive("ahk_id " targetHwnd)
}

; Restores the saved clipboard only with proof that the current content still
; belongs to the operation:
;   seqOwned != 0      our write completed -> restores if the sequence has not
;                      changed since then;
;   seqAfterWrite != 0 the clipboard was emptied by us and the write
;                      failed -> restores if nothing external appeared after;
;   both 0             nothing was touched -> restores if nothing changed since the backup.
; Any other sequence means another application took over the clipboard:
; the external content is preserved and the restore is reported as "skipped".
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

; Writes the path as plain text (CF_UNICODETEXT) and returns the clipboard
; sequence read right after the write closes; on failure it always throws and
; seqAfterWrite receives the observed sequence (0 when the clipboard was not
; even opened/emptied). No CF_HDROP: the user pastes only the path.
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
