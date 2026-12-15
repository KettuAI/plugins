//! Platform-independent Windows keyboard & mouse input state machine.
//!
//! Tracks every synthetic key, modifier, and mouse button pressed by a remote viewer session so
//! that:
//! - Modifier keys (`ControlLeft/Right`, `ShiftLeft/Right`, `AltLeft/Right`, `MetaLeft/Right`)
//!   always emit symmetric Down/Up pairs with identical `(vk, extended)` flags (no double
//!   injection of `VK_CONTROL` + `VK_LWIN`, no phantom stuck left modifiers on `Up`).
//! - Smart primary modifier mapping (`Meta` -> `Ctrl` when `map_primary_modifier` is enabled)
//!   releases the exact `WindowsKeySpec` that was pressed even if `modifiers` is empty on `Up`
//!   or `map_primary_modifier` changes mid-hold.
//! - Implicit modifiers synthesized from `event.modifiers` (when a client held a modifier prior
//!   to focus, or during `AltGr` combos) are automatically released as soon as the non-modifier
//!   key lifts or the modifier disappears from subsequent events.
//! - Stale modifiers whose `keyup` was dropped by the viewer OS (`Alt+Tab`, `Cmd+Tab`, `Win+D`,
//!   `Cmd+W`, or window blur) are automatically reconciled on the next key or mouse event, before
//!   Unicode `Text` injection, and immediately on disconnect / `View` mode / pause / explicit
//!   `input.releaseAll` / shutdown.

#![allow(dead_code)]

use crate::keymap::{
    modifier_to_windows_spec, resolve_windows_key_spec, w3c_code_modifier_key,
    windows_modifier_specs, windows_vk_modifier_family, WindowsKeySpec, WindowsModifierFamily,
};
use rd_protocol::{KeyAction, ModifierKey, MouseButton, MouseButtonAction};
use std::collections::HashMap;

/// A single low-level Windows keyboard event (`SendInput` `INPUT_KEYBOARD`) produced by
/// [`WindowsInputTracker`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinKeyEvent {
    pub spec: WindowsKeySpec,
    pub is_up: bool,
}

impl WinKeyEvent {
    #[inline]
    pub const fn down(spec: WindowsKeySpec) -> Self {
        Self { spec, is_up: false }
    }

    #[inline]
    pub const fn up(spec: WindowsKeySpec) -> Self {
        Self { spec, is_up: true }
    }
}

/// Planned key transitions surrounding a `MouseButton` event.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MouseButtonKeyPlan {
    /// Key events to inject BEFORE the mouse move/button action (stale modifier releases +
    /// temporary modifier downs not already held).
    pub pre_keys: Vec<WinKeyEvent>,
    /// Key events to inject AFTER the mouse button action (releasing only the temporary
    /// modifiers pressed in `pre_keys`, never disturbing modifiers actively held via `Key`).
    pub post_keys: Vec<WinKeyEvent>,
}

/// Result of [`WindowsInputTracker::release_all`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReleaseAllPlan {
    pub key_ups: Vec<WinKeyEvent>,
    pub mouse_ups: Vec<MouseButton>,
}

impl ReleaseAllPlan {
    pub fn is_empty(&self) -> bool {
        self.key_ups.is_empty() && self.mouse_ups.is_empty()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct TrackedCode {
    spec: WindowsKeySpec,
    modifier_key: Option<ModifierKey>,
    /// True when the `Down` event that pressed this modifier reported the modifier itself in
    /// `event.modifiers` (true for browser/desktop viewer `keydown` events), allowing safe stale
    /// reconciliation if the OS later swallows `keyup` during a window switch or blur.
    reported_in_modifiers: bool,
}

/// Stateful per-host Windows input tracker guaranteeing symmetric press/release of every
/// synthetic Virtual-Key and mouse button.
#[derive(Debug, Default)]
pub struct WindowsInputTracker {
    pressed_codes: HashMap<String, TrackedCode>,
    implicit_mods: Vec<(ModifierKey, WindowsKeySpec)>,
    held_vk_counts: HashMap<WindowsKeySpec, u32>,
    held_mouse_buttons: Vec<MouseButton>,
}

impl WindowsInputTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns true if any synthetic key, modifier, or mouse button is currently tracked as held.
    pub fn has_held_inputs(&self) -> bool {
        !self.held_vk_counts.is_empty() || !self.held_mouse_buttons.is_empty()
    }

    /// Returns a sorted snapshot of all currently held `WindowsKeySpec`s (useful for diagnostics
    /// and tests).
    pub fn held_keys(&self) -> Vec<WindowsKeySpec> {
        let mut keys: Vec<WindowsKeySpec> = self.held_vk_counts.keys().copied().collect();
        keys.sort();
        keys
    }

    fn has_modifier_family(&self, family: WindowsModifierFamily) -> bool {
        self.held_vk_counts
            .keys()
            .any(|spec| windows_vk_modifier_family(spec.vk) == Some(family))
    }

    fn has_explicit_ctrl_held(&self) -> bool {
        self.pressed_codes
            .values()
            .any(|t| t.modifier_key == Some(ModifierKey::Ctrl))
    }

    fn has_non_modifier_code_held(&self) -> bool {
        self.pressed_codes.values().any(|t| t.modifier_key.is_none())
    }

    fn acquire_vk(&mut self, spec: WindowsKeySpec, ops: &mut Vec<WinKeyEvent>) {
        let entry = self.held_vk_counts.entry(spec).or_insert(0);
        if *entry == 0 {
            ops.push(WinKeyEvent::down(spec));
        }
        *entry += 1;
    }

    fn release_vk(&mut self, spec: WindowsKeySpec, ops: &mut Vec<WinKeyEvent>) {
        if let Some(count) = self.held_vk_counts.get_mut(&spec) {
            if *count <= 1 {
                self.held_vk_counts.remove(&spec);
                ops.push(WinKeyEvent::up(spec));
            } else {
                *count -= 1;
            }
        }
    }

    fn modifier_present_in_list(modifiers: &[ModifierKey], kind: ModifierKey) -> bool {
        match kind {
            ModifierKey::Ctrl => {
                modifiers.contains(&ModifierKey::Ctrl) || modifiers.contains(&ModifierKey::Primary)
            }
            ModifierKey::Primary => {
                modifiers.contains(&ModifierKey::Primary) || modifiers.contains(&ModifierKey::Ctrl)
            }
            other => modifiers.contains(&other),
        }
    }

    /// Releases any tracked modifier whose `keyup` was missed by the client (e.g., `Alt+Tab`,
    /// `Cmd+Tab`, `Cmd+W`, or window blur) whenever a newer browser event reports that modifier
    /// is no longer held.
    fn reconcile_stale_modifiers(
        &mut self,
        modifiers: &[ModifierKey],
        exclude_code: Option<&str>,
        ops: &mut Vec<WinKeyEvent>,
    ) {
        let mut stale_codes: Vec<String> = self
            .pressed_codes
            .iter()
            .filter_map(|(code, tracked)| {
                if exclude_code == Some(code.as_str()) {
                    return None;
                }
                if !tracked.reported_in_modifiers {
                    return None;
                }
                let mod_key = tracked.modifier_key?;
                if !Self::modifier_present_in_list(modifiers, mod_key) {
                    Some(code.clone())
                } else {
                    None
                }
            })
            .collect();
        stale_codes.sort();

        for code in stale_codes {
            if let Some(tracked) = self.pressed_codes.remove(&code) {
                self.release_vk(tracked.spec, ops);
            }
        }

        let mut retained = Vec::with_capacity(self.implicit_mods.len());
        let implicit = std::mem::take(&mut self.implicit_mods);
        for (mod_key, spec) in implicit {
            if Self::modifier_present_in_list(modifiers, mod_key) {
                retained.push((mod_key, spec));
            } else {
                self.release_vk(spec, ops);
            }
        }
        self.implicit_mods = retained;
    }

    fn release_all_implicit_mods(&mut self, ops: &mut Vec<WinKeyEvent>) {
        let implicit = std::mem::take(&mut self.implicit_mods);
        for (_, spec) in implicit.into_iter().rev() {
            self.release_vk(spec, ops);
        }
    }

    /// Plans low-level Windows key events for a `RemoteDesktopInputEvent::Key`.
    pub fn plan_key(
        &mut self,
        code: &str,
        action: KeyAction,
        modifiers: &[ModifierKey],
        map_primary_modifier: bool,
    ) -> Vec<WinKeyEvent> {
        let mut ops = Vec::new();
        let self_mod = w3c_code_modifier_key(code);

        match action {
            KeyAction::Down => {
                self.reconcile_stale_modifiers(modifiers, Some(code), &mut ops);

                if let Some(&existing) = self.pressed_codes.get(code) {
                    // Suppress OS key-repeat for already-held modifier keys (prevents duplicate
                    // modifier downs and refcount inflation); allow repeat for regular keys.
                    if existing.modifier_key.is_none() {
                        ops.push(WinKeyEvent::down(existing.spec));
                    }
                    return ops;
                }

                let explicit_ctrl_held = self.has_explicit_ctrl_held();
                let Some(spec) =
                    resolve_windows_key_spec(code, modifiers, map_primary_modifier, explicit_ctrl_held)
                else {
                    return ops;
                };

                if let Some(mod_key) = self_mod {
                    // Standalone modifier key: press ONLY its own resolved spec (never inject
                    // `event.modifiers` on top of it, preventing `MetaLeft` from injecting both
                    // `VK_CONTROL` and `VK_LWIN` or `AltRight` from leaking `VK_LCONTROL`).
                    let reported_in_modifiers = Self::modifier_present_in_list(modifiers, mod_key);
                    self.pressed_codes.insert(
                        code.to_string(),
                        TrackedCode {
                            spec,
                            modifier_key: Some(mod_key),
                            reported_in_modifiers,
                        },
                    );
                    self.acquire_vk(spec, &mut ops);
                } else {
                    // Non-modifier key: synthesize any modifier reported in `event.modifiers`
                    // that is not already covered by an active physical modifier key, tracking
                    // it in `implicit_mods` so it is guaranteed to be released on key-up.
                    let has_explicit_ctrl =
                        explicit_ctrl_held || modifiers.contains(&ModifierKey::Ctrl);
                    for &m in modifiers {
                        let mod_spec =
                            modifier_to_windows_spec(m, map_primary_modifier, has_explicit_ctrl);
                        let family = windows_vk_modifier_family(mod_spec.vk);
                        let already_held = family
                            .map(|f| self.has_modifier_family(f))
                            .unwrap_or(false);
                        if !already_held {
                            self.implicit_mods.push((m, mod_spec));
                            self.acquire_vk(mod_spec, &mut ops);
                        }
                    }

                    self.pressed_codes.insert(
                        code.to_string(),
                        TrackedCode {
                            spec,
                            modifier_key: None,
                            reported_in_modifiers: false,
                        },
                    );
                    self.acquire_vk(spec, &mut ops);
                }
            }
            KeyAction::Up => {
                if let Some(tracked) = self.pressed_codes.remove(code) {
                    // Always release the EXACT WindowsKeySpec that was pressed for `code`, even
                    // if `map_primary_modifier` changed or `modifiers` is empty on `keyup`.
                    self.release_vk(tracked.spec, &mut ops);
                } else if let Some(mod_key) = self_mod {
                    // If a modifier was held implicitly (pressed before viewer gained focus) and
                    // is now explicitly released, clear that implicit hold cleanly.
                    let mut retained = Vec::with_capacity(self.implicit_mods.len());
                    let implicit = std::mem::take(&mut self.implicit_mods);
                    for (m, spec) in implicit {
                        if m == mod_key {
                            self.release_vk(spec, &mut ops);
                        } else {
                            retained.push((m, spec));
                        }
                    }
                    self.implicit_mods = retained;
                }

                self.reconcile_stale_modifiers(modifiers, None, &mut ops);

                // Once no non-modifier keys remain pressed, release any temporary implicit
                // modifiers so they can never outlive the chord that synthesized them.
                if !self.has_non_modifier_code_held() {
                    self.release_all_implicit_mods(&mut ops);
                }
            }
            KeyAction::Press => {
                // Atomic press+release (typically programmatic shortcuts): synthesize only
                // modifiers that are neither the key itself nor already held, then release them
                // symmetrically in reverse order.
                let explicit_ctrl_held = self.has_explicit_ctrl_held();
                let Some(spec) =
                    resolve_windows_key_spec(code, modifiers, map_primary_modifier, explicit_ctrl_held)
                else {
                    return ops;
                };
                let self_family = windows_vk_modifier_family(spec.vk);
                let mut temp_mods = Vec::new();
                for mod_spec in windows_modifier_specs(modifiers, map_primary_modifier) {
                    let family = windows_vk_modifier_family(mod_spec.vk);
                    if self_family.is_some() && family == self_family {
                        continue;
                    }
                    let already_held = family
                        .map(|f| self.has_modifier_family(f))
                        .unwrap_or(false);
                    if !already_held && !temp_mods.contains(&mod_spec) {
                        temp_mods.push(mod_spec);
                    }
                }

                for &m in &temp_mods {
                    ops.push(WinKeyEvent::down(m));
                }
                ops.push(WinKeyEvent::down(spec));
                ops.push(WinKeyEvent::up(spec));
                for &m in temp_mods.iter().rev() {
                    ops.push(WinKeyEvent::up(m));
                }
            }
        }

        ops
    }

    /// Plans modifier reconciliation/wrapping and tracks mouse button state for a
    /// `RemoteDesktopInputEvent::MouseButton`.
    pub fn plan_mouse_button(
        &mut self,
        button: MouseButton,
        action: MouseButtonAction,
        modifiers: &[ModifierKey],
        map_primary_modifier: bool,
    ) -> MouseButtonKeyPlan {
        let mut plan = MouseButtonKeyPlan::default();

        // Clicking back into the viewer with `modifiers: []` immediately heals any stale
        // modifier whose `keyup` was missed while unfocused.
        self.reconcile_stale_modifiers(modifiers, None, &mut plan.pre_keys);

        let mut temp_mods = Vec::new();
        for mod_spec in windows_modifier_specs(modifiers, map_primary_modifier) {
            let family = windows_vk_modifier_family(mod_spec.vk);
            let already_held = family
                .map(|f| self.has_modifier_family(f))
                .unwrap_or(false);
            if !already_held && !temp_mods.contains(&mod_spec) {
                temp_mods.push(mod_spec);
            }
        }

        for &m in &temp_mods {
            plan.pre_keys.push(WinKeyEvent::down(m));
        }
        for &m in temp_mods.iter().rev() {
            plan.post_keys.push(WinKeyEvent::up(m));
        }

        match action {
            MouseButtonAction::Down => {
                if !self.held_mouse_buttons.contains(&button) {
                    self.held_mouse_buttons.push(button);
                }
            }
            MouseButtonAction::Up | MouseButtonAction::Click | MouseButtonAction::DoubleClick => {
                self.held_mouse_buttons.retain(|&b| b != button);
            }
        }

        plan
    }

    /// Releases any currently held `Ctrl`, `Alt`, or `Win` modifiers before injecting Unicode text
    /// (`KEYEVENTF_UNICODE`). This prevents `Cmd+V` / `Ctrl+V` clipboard pastes (when the viewer
    /// sent `MetaLeft`/`ControlLeft` `Down` before handling native paste as `Text`) from either
    /// interfering with text injection or stranding the modifier if focus shifts.
    pub fn plan_before_text(&mut self) -> Vec<WinKeyEvent> {
        let mut ops = Vec::new();
        let mut to_release: Vec<String> = self
            .pressed_codes
            .iter()
            .filter_map(|(code, tracked)| {
                let family = windows_vk_modifier_family(tracked.spec.vk)?;
                if family != WindowsModifierFamily::Shift {
                    Some(code.clone())
                } else {
                    None
                }
            })
            .collect();
        to_release.sort();

        for code in to_release {
            if let Some(tracked) = self.pressed_codes.remove(&code) {
                self.release_vk(tracked.spec, &mut ops);
            }
        }

        let mut retained = Vec::with_capacity(self.implicit_mods.len());
        let implicit = std::mem::take(&mut self.implicit_mods);
        for (m, spec) in implicit {
            if windows_vk_modifier_family(spec.vk) == Some(WindowsModifierFamily::Shift) {
                retained.push((m, spec));
            } else {
                self.release_vk(spec, &mut ops);
            }
        }
        self.implicit_mods = retained;

        ops
    }

    /// Releases EVERY currently held key, modifier, and mouse button cleanly and resets tracking
    /// state. Idempotent: calling twice produces an empty plan on the second call.
    pub fn release_all(&mut self) -> ReleaseAllPlan {
        let mut non_mod_specs = Vec::new();
        let mut mod_specs = Vec::new();

        for &spec in self.held_vk_counts.keys() {
            if windows_vk_modifier_family(spec.vk).is_some() {
                mod_specs.push(spec);
            } else {
                non_mod_specs.push(spec);
            }
        }
        non_mod_specs.sort();
        mod_specs.sort();

        let mut key_ups = Vec::with_capacity(non_mod_specs.len() + mod_specs.len());
        for spec in non_mod_specs {
            key_ups.push(WinKeyEvent::up(spec));
        }
        for spec in mod_specs {
            key_ups.push(WinKeyEvent::up(spec));
        }

        let mouse_ups: Vec<MouseButton> = self.held_mouse_buttons.drain(..).rev().collect();

        self.pressed_codes.clear();
        self.implicit_mods.clear();
        self.held_vk_counts.clear();

        ReleaseAllPlan { key_ups, mouse_ups }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keymap::{
        VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_RWIN,
    };

    const LCTRL: WindowsKeySpec = WindowsKeySpec { vk: VK_LCONTROL, extended: false };
    const RCTRL: WindowsKeySpec = WindowsKeySpec { vk: VK_RCONTROL, extended: true };
    const LALT: WindowsKeySpec = WindowsKeySpec { vk: VK_LMENU, extended: false };
    const RALT: WindowsKeySpec = WindowsKeySpec { vk: VK_RMENU, extended: true };
    const LSHIFT: WindowsKeySpec = WindowsKeySpec { vk: VK_LSHIFT, extended: false };
    const RSHIFT: WindowsKeySpec = WindowsKeySpec { vk: VK_RSHIFT, extended: false };
    const LWIN: WindowsKeySpec = WindowsKeySpec { vk: VK_LWIN, extended: true };
    const RWIN: WindowsKeySpec = WindowsKeySpec { vk: VK_RWIN, extended: true };
    const KEY_C: WindowsKeySpec = WindowsKeySpec { vk: b'C' as u16, extended: false };
    const KEY_V: WindowsKeySpec = WindowsKeySpec { vk: b'V' as u16, extended: false };
    const KEY_A: WindowsKeySpec = WindowsKeySpec { vk: b'A' as u16, extended: false };
    const KEY_Q: WindowsKeySpec = WindowsKeySpec { vk: b'Q' as u16, extended: false };

    #[test]
    fn meta_left_smart_mapping_press_and_release_never_sticks_ctrl_or_win() {
        // Regression test for KettuAI/Kettu#6069:
        // Pressing MetaLeft (Cmd on macOS) with `map_primary_modifier = true` previously injected
        // BOTH VK_CONTROL and VK_LWIN on Down, and only released VK_LWIN on Up (because DOM
        // keyup reports empty `modifiers: []`), leaving VK_LCONTROL permanently stuck!
        let mut tracker = WindowsInputTracker::new();

        let down = tracker.plan_key("MetaLeft", KeyAction::Down, &[ModifierKey::Meta], true);
        assert_eq!(down, vec![WinKeyEvent::down(LCTRL)]);

        let c_down = tracker.plan_key("KeyC", KeyAction::Down, &[ModifierKey::Meta], true);
        assert_eq!(c_down, vec![WinKeyEvent::down(KEY_C)]);

        let c_up = tracker.plan_key("KeyC", KeyAction::Up, &[ModifierKey::Meta], true);
        assert_eq!(c_up, vec![WinKeyEvent::up(KEY_C)]);

        // Ctrl stays held so a follow-up Cmd+V works without re-pressing Ctrl.
        let v_down = tracker.plan_key("KeyV", KeyAction::Down, &[ModifierKey::Meta], true);
        assert_eq!(v_down, vec![WinKeyEvent::down(KEY_V)]);

        let v_up = tracker.plan_key("KeyV", KeyAction::Up, &[ModifierKey::Meta], true);
        assert_eq!(v_up, vec![WinKeyEvent::up(KEY_V)]);

        // Browser keyup for MetaLeft sends empty `modifiers: []` -> releases LCTRL symmetrically.
        let up = tracker.plan_key("MetaLeft", KeyAction::Up, &[], true);
        assert_eq!(up, vec![WinKeyEvent::up(LCTRL)]);
        assert!(!tracker.has_held_inputs());
    }

    #[test]
    fn meta_left_without_primary_mapping_uses_extended_lwin_symmetrically() {
        let mut tracker = WindowsInputTracker::new();

        let down = tracker.plan_key("MetaLeft", KeyAction::Down, &[ModifierKey::Meta], false);
        assert_eq!(down, vec![WinKeyEvent::down(LWIN)]);

        // Auto-repeat while holding Win must not emit duplicate downs or leak refcounts.
        let repeat = tracker.plan_key("MetaLeft", KeyAction::Down, &[ModifierKey::Meta], false);
        assert!(repeat.is_empty());

        let up = tracker.plan_key("MetaLeft", KeyAction::Up, &[], false);
        assert_eq!(up, vec![WinKeyEvent::up(LWIN)]);
        assert!(!tracker.has_held_inputs());
    }

    #[test]
    fn left_and_right_modifiers_preserve_extended_flags_symmetrically() {
        let mut tracker = WindowsInputTracker::new();
        let cases = [
            ("ControlLeft", ModifierKey::Ctrl, LCTRL),
            ("ControlRight", ModifierKey::Ctrl, RCTRL),
            ("AltLeft", ModifierKey::Alt, LALT),
            ("AltRight", ModifierKey::Alt, RALT),
            ("ShiftLeft", ModifierKey::Shift, LSHIFT),
            ("ShiftRight", ModifierKey::Shift, RSHIFT),
            ("MetaLeft", ModifierKey::Meta, LWIN),
            ("MetaRight", ModifierKey::Meta, RWIN),
        ];

        for (code, mod_key, expected) in cases {
            let down = tracker.plan_key(code, KeyAction::Down, &[mod_key], false);
            assert_eq!(down, vec![WinKeyEvent::down(expected)], "down for {code}");

            // Pressing a letter while holding a right-side modifier must NOT inject the left-side
            // sibling modifier!
            let a_down = tracker.plan_key("KeyA", KeyAction::Down, &[mod_key], false);
            assert_eq!(a_down, vec![WinKeyEvent::down(KEY_A)], "KeyA down under {code}");
            let a_up = tracker.plan_key("KeyA", KeyAction::Up, &[mod_key], false);
            assert_eq!(a_up, vec![WinKeyEvent::up(KEY_A)], "KeyA up under {code}");

            let up = tracker.plan_key(code, KeyAction::Up, &[], false);
            assert_eq!(up, vec![WinKeyEvent::up(expected)], "up for {code}");
            assert!(!tracker.has_held_inputs(), "nothing held after {code}");
        }
    }

    #[test]
    fn ctrl_plus_meta_held_together_releases_both_cleanly() {
        let mut tracker = WindowsInputTracker::new();

        assert_eq!(
            tracker.plan_key("ControlLeft", KeyAction::Down, &[ModifierKey::Ctrl], true),
            vec![WinKeyEvent::down(LCTRL)]
        );
        // With Ctrl explicitly held, MetaLeft resolves to VK_LWIN (extended) even with smart map on.
        assert_eq!(
            tracker.plan_key(
                "MetaLeft",
                KeyAction::Down,
                &[ModifierKey::Ctrl, ModifierKey::Meta],
                true
            ),
            vec![WinKeyEvent::down(LWIN)]
        );
        // Even if map_primary_modifier flips mid-hold, releasing MetaLeft releases exact LWIN.
        assert_eq!(
            tracker.plan_key("MetaLeft", KeyAction::Up, &[ModifierKey::Ctrl], false),
            vec![WinKeyEvent::up(LWIN)]
        );
        assert_eq!(
            tracker.plan_key("ControlLeft", KeyAction::Up, &[], false),
            vec![WinKeyEvent::up(LCTRL)]
        );
        assert!(!tracker.has_held_inputs());
    }

    #[test]
    fn altgr_ctrl_alt_combo_never_leaks_ctrl_or_alt() {
        let mut tracker = WindowsInputTracker::new();

        // On European layouts, AltGr sends AltRight with [Ctrl, Alt].
        let gr_down = tracker.plan_key(
            "AltRight",
            KeyAction::Down,
            &[ModifierKey::Ctrl, ModifierKey::Alt],
            true,
        );
        assert_eq!(gr_down, vec![WinKeyEvent::down(RALT)]);

        let q_down = tracker.plan_key(
            "KeyQ",
            KeyAction::Down,
            &[ModifierKey::Ctrl, ModifierKey::Alt],
            true,
        );
        assert_eq!(q_down, vec![WinKeyEvent::down(LCTRL), WinKeyEvent::down(KEY_Q)]);

        // Lifting KeyQ immediately releases the implicit LCTRL while RALT remains held.
        let q_up = tracker.plan_key(
            "KeyQ",
            KeyAction::Up,
            &[ModifierKey::Ctrl, ModifierKey::Alt],
            true,
        );
        assert_eq!(q_up, vec![WinKeyEvent::up(KEY_Q), WinKeyEvent::up(LCTRL)]);

        let gr_up = tracker.plan_key("AltRight", KeyAction::Up, &[], true);
        assert_eq!(gr_up, vec![WinKeyEvent::up(RALT)]);
        assert!(!tracker.has_held_inputs());
    }

    #[test]
    fn dropped_modifier_keyup_heals_on_next_key_click_text_and_release_all() {
        // 1. Heal on next regular key after missed Alt+Tab / Cmd+Tab keyup.
        let mut tracker = WindowsInputTracker::new();
        tracker.plan_key("AltLeft", KeyAction::Down, &[ModifierKey::Alt], true);
        tracker.plan_key("MetaLeft", KeyAction::Down, &[ModifierKey::Alt, ModifierKey::Meta], true);
        // Browser drops both keyups on window switch; next regular key arrives with modifiers=[].
        let ops = tracker.plan_key("KeyA", KeyAction::Down, &[], true);
        assert_eq!(
            ops,
            vec![
                WinKeyEvent::up(LALT),
                WinKeyEvent::up(LCTRL),
                WinKeyEvent::down(KEY_A),
            ]
        );
        tracker.plan_key("KeyA", KeyAction::Up, &[], true);
        assert!(!tracker.has_held_inputs());

        // 2. Heal on next mouse click with modifiers=[].
        tracker.plan_key("ControlLeft", KeyAction::Down, &[ModifierKey::Ctrl], true);
        let click_plan =
            tracker.plan_mouse_button(MouseButton::Left, MouseButtonAction::Click, &[], true);
        assert_eq!(click_plan.pre_keys, vec![WinKeyEvent::up(LCTRL)]);
        assert!(click_plan.post_keys.is_empty());
        assert!(!tracker.has_held_inputs());

        // 3. Heal on native paste (`Text`) after Cmd+V where viewer sent MetaLeft Down then Text.
        tracker.plan_key("MetaLeft", KeyAction::Down, &[ModifierKey::Meta], true);
        let pre_text = tracker.plan_before_text();
        assert_eq!(pre_text, vec![WinKeyEvent::up(LCTRL)]);
        assert!(!tracker.has_held_inputs());

        // 4. `release_all` releases held non-modifiers, modifiers, and mouse buttons cleanly.
        tracker.plan_key("ControlLeft", KeyAction::Down, &[ModifierKey::Ctrl], false);
        tracker.plan_key("MetaLeft", KeyAction::Down, &[ModifierKey::Ctrl, ModifierKey::Meta], false);
        tracker.plan_key("KeyC", KeyAction::Down, &[ModifierKey::Ctrl, ModifierKey::Meta], false);
        tracker.plan_mouse_button(
            MouseButton::Left,
            MouseButtonAction::Down,
            &[ModifierKey::Ctrl, ModifierKey::Meta],
            false,
        );
        assert!(tracker.has_held_inputs());

        let released = tracker.release_all();
        assert_eq!(
            released.key_ups,
            vec![
                WinKeyEvent::up(KEY_C),
                WinKeyEvent::up(LWIN),
                WinKeyEvent::up(LCTRL),
            ]
        );
        assert_eq!(released.mouse_ups, vec![MouseButton::Left]);
        assert!(!tracker.has_held_inputs());
        // Idempotent second call.
        assert!(tracker.release_all().is_empty());
    }

    #[test]
    fn mouse_click_respects_held_modifiers_and_wraps_ephemeral_modifiers_with_extended_flags() {
        let mut tracker = WindowsInputTracker::new();

        // When ShiftLeft is already held, Shift+Click does NOT prematurely release ShiftLeft!
        tracker.plan_key("ShiftLeft", KeyAction::Down, &[ModifierKey::Shift], false);
        let shift_click = tracker.plan_mouse_button(
            MouseButton::Left,
            MouseButtonAction::Down,
            &[ModifierKey::Shift],
            false,
        );
        assert!(shift_click.pre_keys.is_empty());
        assert!(shift_click.post_keys.is_empty());

        // Ephemeral Meta+Click (with map_primary=false) wraps with extended LWIN Down/Up cleanly.
        let win_click = tracker.plan_mouse_button(
            MouseButton::Left,
            MouseButtonAction::Click,
            &[ModifierKey::Shift, ModifierKey::Meta],
            false,
        );
        assert_eq!(win_click.pre_keys, vec![WinKeyEvent::down(LWIN)]);
        assert_eq!(win_click.post_keys, vec![WinKeyEvent::up(LWIN)]);
        assert_eq!(tracker.held_keys(), vec![LSHIFT]);

        tracker.plan_key("ShiftLeft", KeyAction::Up, &[], false);
        assert!(!tracker.has_held_inputs());
    }

    #[test]
    fn atomic_press_shortcut_is_symmetric_and_leaves_zero_held_state() {
        let mut tracker = WindowsInputTracker::new();

        let press_meta_c = tracker.plan_key("KeyC", KeyAction::Press, &[ModifierKey::Meta], true);
        assert_eq!(
            press_meta_c,
            vec![
                WinKeyEvent::down(LCTRL),
                WinKeyEvent::down(KEY_C),
                WinKeyEvent::up(KEY_C),
                WinKeyEvent::up(LCTRL),
            ]
        );
        assert!(!tracker.has_held_inputs());

        // Pressing a standalone modifier via `KeyAction::Press` must not double-press it.
        let press_win = tracker.plan_key("MetaLeft", KeyAction::Press, &[ModifierKey::Meta], false);
        assert_eq!(press_win, vec![WinKeyEvent::down(LWIN), WinKeyEvent::up(LWIN)]);
        assert!(!tracker.has_held_inputs());
    }
}
