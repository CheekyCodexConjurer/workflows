#Requires AutoHotkey v2.0
#SingleInstance Force
#Include lib\prompt_attachment.ahk

; Workflows PromptPad
; Injects the mode command into the active prompt.
; Ctrl+CapsLock+V saves the clipboard text as a .md in .local/prompts/ and pastes
; ONLY the absolute file path as plain text into the target window; if the focus
; changes before Ctrl+V the paste is canceled (without stealing focus) and the
; status reports only what happened.
; The mode list reflects the AGENTS.md mode table (source of truth).
; Limits: no backend, no daemon, no fixed agent count, no hooks.

SendMode "Input"
SetWorkingDir A_ScriptDir
SetScrollLockState "Off"

ShowStatus(text) {
    ToolTip text
    SetTimer () => ToolTip(), -900
}

PastePrompt(text) {
    savedClipboard := ClipboardAll()
    A_Clipboard := text

    if !ClipWait(1) {
        A_Clipboard := savedClipboard
        ShowStatus "Clipboard indisponivel"
        return
    }

    Send "^v"
    Sleep 80
    A_Clipboard := savedClipboard
}

ScrollLock:: {
    isOn := GetKeyState("ScrollLock", "T")
    SetScrollLockState isOn ? "Off" : "On"
    ShowStatus isOn ? "Prompt pad: OFF" : "Prompt pad: ON"
}

#HotIf GetKeyState("ScrollLock", "T")

; --- Official modes (Numpad 1-5); Numpad6-Numpad9 keep their normal behavior ---
Numpad1::PastePrompt("$workflows mode=PLANNING")
Numpad2::PastePrompt("$workflows mode=DELIVER")
Numpad3::PastePrompt("$workflows mode=BUG.INV")
Numpad4::PastePrompt("$workflows mode=RESEARCH")
Numpad5::PastePrompt("$workflows mode=OPTIMIZE")

#HotIf

; The combo prefix suppresses the native toggle during the shortcut; outside the
; combo CapsLock keeps toggling normally on key-up.
*CapsLock::CapsLockNoop()
CapsLock up::ToggleCapsLock()

#HotIf GetKeyState("Ctrl")
CapsLock & v::AttachClipboardPrompt()
#HotIf

CapsLockNoop() {
}

ToggleCapsLock() {
    SetCapsLockState GetKeyState("CapsLock", "T") ? "Off" : "On"
}

AttachClipboardPrompt() {
    result := PromptAttachment_Attach(A_ScriptDir . "\..\.local\prompts")
    switch result.status {
        case "ok":
            message := "Prompt salvo; colagem do caminho enviada"
            if result.HasProp("fileName")
                message .= "`n" . result.fileName
            if result.HasProp("warning")
                message .= "`n" . result.warning
            ShowStatus message
        case "focus_changed":
            if result.HasProp("stage") && result.stage = "before_paste"
                message := "Prompt salvo; colagem cancelada antes do Ctrl+V"
            else
                message := "Prompt salvo; colagem cancelada"
            if result.HasProp("warning")
                message .= "`n" . result.warning
            ShowStatus message
        case "notext":
            ShowStatus "Clipboard não contém texto"
        case "busy":
            ShowStatus "Prompt attachment em andamento"
        case "error":
            if result.HasProp("filePath")
                message := "Prompt salvo; falha na colagem"
            else
                message := "Falha ao salvar prompt"
            if result.HasProp("warning")
                message .= "`n" . result.warning
            ShowStatus message
        default:
            ShowStatus "Falha ao salvar prompt"
    }
}
