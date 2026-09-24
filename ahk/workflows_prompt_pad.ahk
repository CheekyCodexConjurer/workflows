#Requires AutoHotkey v2.0
#SingleInstance Force

; Workflows PromptPad
; Injeta o comando do modo no prompt ativo.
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
; Numpad8 e NumpadDot livres (modos removidos).
Numpad9::PastePrompt("$workflows mode=RESEARCH.DEEP")

#HotIf
