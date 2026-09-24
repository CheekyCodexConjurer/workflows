#Requires AutoHotkey v2.0
#SingleInstance Force
#Include lib\prompt_attachment.ahk

; Workflows PromptPad
; Injeta o comando do modo no prompt ativo.
; Ctrl+CapsLock+V anexa o texto do clipboard como .md de .local/prompts/.
; A lista de modos reflete .agents/skills/workflows/SKILL.md (fonte de verdade).
; Limites: sem backend, sem daemon, sem contagem fixa de agentes, sem hooks.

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

; --- Modos oficiais (Numpad) ---
Numpad0::PastePrompt("$workflows mode=PLAN")
Numpad1::PastePrompt("$workflows mode=DELIVER")
Numpad2::PastePrompt("$workflows mode=REVIEW")
Numpad3::PastePrompt("$workflows mode=COMMIT")
Numpad4::PastePrompt("$workflows mode=BUG.INV")
Numpad5::PastePrompt("$workflows mode=BUG.FIX")
Numpad6::PastePrompt("$workflows mode=DEBUG")
Numpad7::PastePrompt("$workflows mode=AUDIT.FIX")
Numpad8::PastePrompt("$workflows mode=BRAIN")
Numpad9::PastePrompt("$workflows mode=RESEARCH.DEEP")

#HotIf

; O prefixo do combo suprime o toggle nativo durante o atalho; fora do combo o
; CapsLock continua alternando normalmente no key-up.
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
            message := "Prompt anexado`n" . result.fileName
            if result.HasProp("warning")
                message .= "`n" . result.warning
            ShowStatus message
        case "notext":
            ShowStatus "Clipboard não contém texto"
        case "busy":
            ShowStatus "Prompt attachment em andamento"
        default:
            ShowStatus "Falha ao anexar prompt"
    }
}
