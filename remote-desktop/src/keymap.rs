//! W3C `KeyboardEvent.code` mapping tables for macOS `CGKeyCode` and Windows Virtual-Key / ScanCode,
//! plus cross-platform primary shortcut modifier normalization.

#![allow(dead_code)]

use rd_protocol::ModifierKey;

/// macOS `CGEventFlags` bitmasks (from `CoreGraphics/CGEventTypes.h`).
pub const MAC_FLAG_SHIFT: u64 = 0x0002_0000;
pub const MAC_FLAG_CONTROL: u64 = 0x0004_0000;
pub const MAC_FLAG_ALTERNATE: u64 = 0x0008_0000;
pub const MAC_FLAG_COMMAND: u64 = 0x0010_0000;

/// Maps modifier keys into macOS `CGEventFlags`.
/// When `map_primary_modifier` is enabled, `Primary` and `Ctrl` shortcuts map to `Command` (`⌘`)
/// unless `Meta` is already explicitly specified alongside `Ctrl`.
pub fn macos_modifier_flags(modifiers: &[ModifierKey], map_primary_modifier: bool) -> u64 {
    let has_explicit_meta = modifiers.contains(&ModifierKey::Meta);
    let mut flags = 0u64;
    for m in modifiers {
        match m {
            ModifierKey::Meta => flags |= MAC_FLAG_COMMAND,
            ModifierKey::Primary => {
                if map_primary_modifier {
                    flags |= MAC_FLAG_COMMAND;
                } else {
                    flags |= MAC_FLAG_CONTROL;
                }
            }
            ModifierKey::Ctrl => {
                if map_primary_modifier && !has_explicit_meta {
                    flags |= MAC_FLAG_COMMAND;
                } else {
                    flags |= MAC_FLAG_CONTROL;
                }
            }
            ModifierKey::Alt => flags |= MAC_FLAG_ALTERNATE,
            ModifierKey::Shift => flags |= MAC_FLAG_SHIFT,
        }
    }
    flags
}

/// Maps a W3C `KeyboardEvent.code` string to a macOS virtual key code (`CGKeyCode`).
pub fn w3c_code_to_macos_keycode(code: &str) -> Option<u16> {
    let kc = match code {
        // Letters (ANSI layout)
        "KeyA" => 0x00,
        "KeyS" => 0x01,
        "KeyD" => 0x02,
        "KeyF" => 0x03,
        "KeyH" => 0x04,
        "KeyG" => 0x05,
        "KeyZ" => 0x06,
        "KeyX" => 0x07,
        "KeyC" => 0x08,
        "KeyV" => 0x09,
        "KeyB" => 0x0B,
        "KeyQ" => 0x0C,
        "KeyW" => 0x0D,
        "KeyE" => 0x0E,
        "KeyR" => 0x0F,
        "KeyY" => 0x10,
        "KeyT" => 0x11,
        "KeyO" => 0x1F,
        "KeyU" => 0x20,
        "KeyI" => 0x22,
        "KeyP" => 0x23,
        "KeyL" => 0x25,
        "KeyJ" => 0x26,
        "KeyK" => 0x28,
        "KeyN" => 0x2D,
        "KeyM" => 0x2E,

        // Digits
        "Digit1" => 0x12,
        "Digit2" => 0x13,
        "Digit3" => 0x14,
        "Digit4" => 0x15,
        "Digit6" => 0x16,
        "Digit5" => 0x17,
        "Equal" => 0x18,
        "Digit9" => 0x19,
        "Digit7" => 0x1A,
        "Minus" => 0x1B,
        "Digit8" => 0x1C,
        "Digit0" => 0x1D,

        // Punctuation
        "BracketRight" => 0x1E,
        "BracketLeft" => 0x21,
        "Quote" => 0x27,
        "Semicolon" => 0x29,
        "Backslash" => 0x2A,
        "Comma" => 0x2B,
        "Slash" => 0x2C,
        "Period" => 0x2F,
        "Backquote" => 0x32,

        // Control & editing keys
        "Enter" | "NumpadEnter" => 0x24,
        "Tab" => 0x30,
        "Space" => 0x31,
        "Backspace" => 0x33,
        "Escape" => 0x35,
        "MetaRight" => 0x36,
        "MetaLeft" => 0x37,
        "ShiftLeft" => 0x38,
        "CapsLock" => 0x39,
        "AltLeft" => 0x3A,
        "ControlLeft" => 0x3B,
        "ShiftRight" => 0x3C,
        "AltRight" => 0x3D,
        "ControlRight" => 0x3E,
        "Delete" => 0x75,

        // Navigation
        "Home" => 0x73,
        "PageUp" => 0x74,
        "End" => 0x77,
        "PageDown" => 0x79,
        "ArrowLeft" => 0x7B,
        "ArrowRight" => 0x7C,
        "ArrowDown" => 0x7D,
        "ArrowUp" => 0x7E,

        // Function keys
        "F1" => 0x7A,
        "F2" => 0x78,
        "F3" => 0x63,
        "F4" => 0x76,
        "F5" => 0x60,
        "F6" => 0x61,
        "F7" => 0x62,
        "F8" => 0x64,
        "F9" => 0x65,
        "F10" => 0x6D,
        "F11" => 0x67,
        "F12" => 0x6F,

        // Numpad
        "Numpad0" => 0x52,
        "Numpad1" => 0x53,
        "Numpad2" => 0x54,
        "Numpad3" => 0x55,
        "Numpad4" => 0x56,
        "Numpad5" => 0x57,
        "Numpad6" => 0x58,
        "Numpad7" => 0x59,
        "Numpad8" => 0x5B,
        "Numpad9" => 0x5C,
        "NumpadDecimal" => 0x41,
        "NumpadMultiply" => 0x43,
        "NumpadAdd" => 0x45,
        "NumpadDivide" => 0x4B,
        "NumpadSubtract" => 0x4E,

        _ => return None,
    };
    Some(kc)
}

/// Windows Virtual-Key and extended-key flag for `SendInput`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowsKeySpec {
    pub vk: u16,
    pub extended: bool,
}

/// Maps modifier keys to Windows virtual-key codes.
/// When `map_primary_modifier` is true on a Windows target, `Primary` and macOS `Meta` shortcuts
/// map to `VK_CONTROL` (`0x11`) so a macOS client's `⌘C` / `⌘V` executes `Ctrl+C` / `Ctrl+V` seamlessly.
pub fn windows_modifier_vks(modifiers: &[ModifierKey], map_primary_modifier: bool) -> Vec<u16> {
    let mut out = Vec::with_capacity(modifiers.len());
    let has_explicit_ctrl = modifiers.contains(&ModifierKey::Ctrl);
    for m in modifiers {
        let vk = match m {
            ModifierKey::Ctrl => 0x11, // VK_CONTROL
            ModifierKey::Primary => 0x11,
            ModifierKey::Meta => {
                if map_primary_modifier && !has_explicit_ctrl {
                    0x11 // Map Command -> Ctrl on Windows when smart mapping is enabled
                } else {
                    0x5B // VK_LWIN
                }
            }
            ModifierKey::Alt => 0x12,   // VK_MENU
            ModifierKey::Shift => 0x10, // VK_SHIFT
        };
        if !out.contains(&vk) {
            out.push(vk);
        }
    }
    out
}

/// Maps a W3C `KeyboardEvent.code` string to a Windows Virtual-Key code and extended-key flag.
pub fn w3c_code_to_windows_vk(code: &str) -> Option<WindowsKeySpec> {
    if let Some(ch) = code.strip_prefix("Key") {
        let b = ch.as_bytes();
        if b.len() == 1 && b[0].is_ascii_uppercase() {
            return Some(WindowsKeySpec {
                vk: b[0] as u16,
                extended: false,
            });
        }
    }
    if let Some(ch) = code.strip_prefix("Digit") {
        let b = ch.as_bytes();
        if b.len() == 1 && b[0].is_ascii_digit() {
            return Some(WindowsKeySpec {
                vk: b[0] as u16,
                extended: false,
            });
        }
    }

    let (vk, extended) = match code {
        "Backspace" => (0x08, false),
        "Tab" => (0x09, false),
        "Enter" => (0x0D, false),
        "NumpadEnter" => (0x0D, true),
        "ShiftLeft" => (0xA0, false),
        "ShiftRight" => (0xA1, false),
        "ControlLeft" => (0xA2, false),
        "ControlRight" => (0xA3, true),
        "AltLeft" => (0xA4, false),
        "AltRight" => (0xA5, true),
        "CapsLock" => (0x14, false),
        "Escape" => (0x1B, false),
        "Space" => (0x20, false),
        "PageUp" => (0x21, true),
        "PageDown" => (0x22, true),
        "End" => (0x23, true),
        "Home" => (0x24, true),
        "ArrowLeft" => (0x25, true),
        "ArrowUp" => (0x26, true),
        "ArrowRight" => (0x27, true),
        "ArrowDown" => (0x28, true),
        "Insert" => (0x2D, true),
        "Delete" => (0x2E, true),
        "MetaLeft" => (0x5B, true),
        "MetaRight" => (0x5C, true),
        "Numpad0" => (0x60, false),
        "Numpad1" => (0x61, false),
        "Numpad2" => (0x62, false),
        "Numpad3" => (0x63, false),
        "Numpad4" => (0x64, false),
        "Numpad5" => (0x65, false),
        "Numpad6" => (0x66, false),
        "Numpad7" => (0x67, false),
        "Numpad8" => (0x68, false),
        "Numpad9" => (0x69, false),
        "NumpadMultiply" => (0x6A, false),
        "NumpadAdd" => (0x6B, false),
        "NumpadSubtract" => (0x6D, false),
        "NumpadDecimal" => (0x6E, false),
        "NumpadDivide" => (0x6F, true),
        "F1" => (0x70, false),
        "F2" => (0x71, false),
        "F3" => (0x72, false),
        "F4" => (0x73, false),
        "F5" => (0x74, false),
        "F6" => (0x75, false),
        "F7" => (0x76, false),
        "F8" => (0x77, false),
        "F9" => (0x78, false),
        "F10" => (0x79, false),
        "F11" => (0x7A, false),
        "F12" => (0x7B, false),
        "Semicolon" => (0xBA, false),
        "Equal" => (0xBB, false),
        "Comma" => (0xBC, false),
        "Minus" => (0xBD, false),
        "Period" => (0xBE, false),
        "Slash" => (0xBF, false),
        "Backquote" => (0xC0, false),
        "BracketLeft" => (0xDB, false),
        "Backslash" => (0xDC, false),
        "BracketRight" => (0xDD, false),
        "Quote" => (0xDE, false),
        _ => return None,
    };
    Some(WindowsKeySpec { vk, extended })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_common_w3c_codes_on_macos_and_windows() {
        assert_eq!(w3c_code_to_macos_keycode("KeyC"), Some(0x08));
        assert_eq!(w3c_code_to_macos_keycode("Enter"), Some(0x24));
        assert_eq!(w3c_code_to_macos_keycode("ArrowUp"), Some(0x7E));
        assert_eq!(w3c_code_to_macos_keycode("F12"), Some(0x6F));
        assert_eq!(w3c_code_to_macos_keycode("UnknownKey"), None);

        assert_eq!(
            w3c_code_to_windows_vk("KeyC"),
            Some(WindowsKeySpec { vk: b'C' as u16, extended: false })
        );
        assert_eq!(
            w3c_code_to_windows_vk("ArrowDown"),
            Some(WindowsKeySpec { vk: 0x28, extended: true })
        );
        assert_eq!(
            w3c_code_to_windows_vk("Delete"),
            Some(WindowsKeySpec { vk: 0x2E, extended: true })
        );
    }

    #[test]
    fn maps_primary_modifiers_cleanly() {
        assert_eq!(macos_modifier_flags(&[ModifierKey::Ctrl], true), MAC_FLAG_COMMAND);
        assert_eq!(macos_modifier_flags(&[ModifierKey::Ctrl], false), MAC_FLAG_CONTROL);
        assert_eq!(
            macos_modifier_flags(&[ModifierKey::Ctrl, ModifierKey::Meta], true),
            MAC_FLAG_CONTROL | MAC_FLAG_COMMAND
        );
        assert_eq!(windows_modifier_vks(&[ModifierKey::Meta], true), vec![0x11]);
        assert_eq!(windows_modifier_vks(&[ModifierKey::Meta], false), vec![0x5B]);
    }
}
