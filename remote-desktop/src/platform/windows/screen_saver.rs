//! Best-effort dismissal of an ordinary screen saver. Never change the user's policy,
//! switch desktops, synthesize input, or terminate a process.

use std::mem::{size_of, size_of_val};
use windows::core::PWSTR;
use windows::Win32::Foundation::{CloseHandle, BOOL, HANDLE, HWND, LPARAM, WPARAM};
use windows::Win32::System::RemoteDesktop::{
    WTSActive, WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW,
    WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_UNLOCK,
};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, EnumDesktopWindows, GetUserObjectInformationW, OpenInputDesktop,
    DESKTOP_READOBJECTS, UOI_NAME,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowLongW, GetWindowThreadProcessId, IsWindowVisible, PostMessageW, SystemParametersInfoW,
    GWL_STYLE, SPI_GETSCREENSAVERRUNNING, SPI_GETSCREENSAVESECURE, SYSTEM_PARAMETERS_INFO_ACTION,
    WM_CLOSE, WS_CAPTION, WS_CHILD, WS_POPUP,
};

fn flag(action: SYSTEM_PARAMETERS_INFO_ACTION) -> Option<bool> {
    let mut value = BOOL::default();
    unsafe {
        SystemParametersInfoW(
            action,
            0,
            Some(std::ptr::addr_of_mut!(value).cast()),
            Default::default(),
        )
        .ok()?;
    }
    Some(value.as_bool())
}

pub(super) fn running() -> bool {
    flag(SPI_GETSCREENSAVERRUNNING) == Some(true)
}

fn unlocked_session(info: &WTSINFOEXW) -> bool {
    if info.Level != 1 {
        return false;
    }
    // Level 1 is the only supported member of the WTSINFOEX union.
    let state = unsafe { &info.Data.WTSInfoExLevel1 };
    state.SessionState == WTSActive && state.SessionFlags == WTS_SESSIONSTATE_UNLOCK as i32
}

fn active_and_unlocked() -> bool {
    let mut buffer = PWSTR::null();
    let mut len = 0;
    unsafe {
        if WTSQuerySessionInformationW(
            WTS_CURRENT_SERVER_HANDLE,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut buffer,
            &mut len,
        )
        .is_err()
            || buffer.is_null()
        {
            return false;
        }
        // WTS returns a byte count and owns the allocation until WTSFreeMemory.
        let allowed = len as usize >= size_of::<WTSINFOEXW>()
            && unlocked_session(&*buffer.0.cast::<WTSINFOEXW>());
        WTSFreeMemory(buffer.0.cast());
        allowed
    }
}

fn unprotected_saver(active: Option<bool>, secure: Option<bool>) -> bool {
    active == Some(true) && secure == Some(false)
}

fn ordinary_saver() -> bool {
    unprotected_saver(
        flag(SPI_GETSCREENSAVERRUNNING),
        flag(SPI_GETSCREENSAVESECURE),
    ) && active_and_unlocked()
}

fn saver_desktop(name: &str) -> bool {
    // Windows runs unsecured savers on Default. Never act on ScreenSaver or Winlogon.
    name.eq_ignore_ascii_case("Default")
}

fn saver_image(path: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("scr"))
}

fn saver_window(style: u32) -> bool {
    style & WS_POPUP.0 != 0 && style & WS_CHILD.0 == 0 && style & WS_CAPTION.0 != WS_CAPTION.0
}

fn is_saver_process(pid: u32) -> bool {
    let mut path = [0u16; 1024];
    let mut len = path.len() as u32;
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return false;
        };
        let queried = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(process);
        queried.is_ok() && saver_image(&String::from_utf16_lossy(&path[..len as usize]))
    }
}

// Only consider a visible top-level popup owned by a .scr, never a settings preview,
// an unrelated foreground app or the screen saver's renderer helper.
unsafe extern "system" fn find_saver(hwnd: HWND, data: LPARAM) -> BOOL {
    let mut pid = 0;
    if !IsWindowVisible(hwnd).as_bool()
        || !saver_window(GetWindowLongW(hwnd, GWL_STYLE) as u32)
        || GetWindowThreadProcessId(hwnd, Some(&mut pid)) == 0
        || !is_saver_process(pid)
    {
        return BOOL(1);
    }
    // EnumDesktopWindows calls us synchronously with the caller's stack slot.
    *(data.0 as *mut Option<(HWND, u32)>) = Some((hwnd, pid));
    BOOL(0)
}

pub(super) fn request_exit(still_allowed: &dyn Fn() -> bool) {
    if !ordinary_saver() {
        return;
    }
    unsafe {
        let Ok(desktop) = OpenInputDesktop(Default::default(), false, DESKTOP_READOBJECTS) else {
            return;
        };
        let mut name = [0u16; 64];
        let mut target: Option<(HWND, u32)> = None;
        if GetUserObjectInformationW(
            HANDLE(desktop.0),
            UOI_NAME,
            Some(name.as_mut_ptr().cast()),
            size_of_val(&name) as u32,
            None,
        )
        .is_ok()
            && saver_desktop(&String::from_utf16_lossy(super::utf16_prefix(&name)))
        {
            let _ = EnumDesktopWindows(
                desktop,
                Some(find_saver),
                LPARAM(std::ptr::addr_of_mut!(target) as isize),
            );
        }
        let _ = CloseDesktop(desktop);
        let Some((hwnd, pid)) = target else {
            return;
        };
        let mut current_pid = 0;
        if ordinary_saver()
            && still_allowed()
            && GetWindowThreadProcessId(hwnd, Some(&mut current_pid)) != 0
            && current_pid == pid
        {
            let _ = PostMessageW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::RemoteDesktop::{
        WTSDisconnected, WTS_SESSIONSTATE_LOCK, WTS_SESSIONSTATE_UNKNOWN,
    };

    #[test]
    fn only_active_explicitly_unlocked_sessions_qualify() {
        let mut info = WTSINFOEXW::default();
        info.Data.WTSInfoExLevel1.SessionState = WTSActive;
        info.Data.WTSInfoExLevel1.SessionFlags = WTS_SESSIONSTATE_UNLOCK as i32;
        assert!(!unlocked_session(&info), "invalid WTS information level");
        info.Level = 1;
        assert!(unlocked_session(&info));
        info.Data.WTSInfoExLevel1.SessionState = WTSDisconnected;
        assert!(!unlocked_session(&info));
        info.Data.WTSInfoExLevel1.SessionState = WTSActive;
        for flags in [WTS_SESSIONSTATE_LOCK, WTS_SESSIONSTATE_UNKNOWN] {
            info.Data.WTSInfoExLevel1.SessionFlags = flags as i32;
            assert!(!unlocked_session(&info));
        }
    }

    #[test]
    fn password_protection_or_unknown_policy_prevents_dismissal() {
        assert!(unprotected_saver(Some(true), Some(false)));
        assert!(!unprotected_saver(Some(true), Some(true)));
        assert!(!unprotected_saver(Some(false), Some(false)));
        assert!(!unprotected_saver(None, Some(false)));
        assert!(!unprotected_saver(Some(true), None));
    }

    #[test]
    fn rejects_secure_desktops_and_renderer_helpers() {
        assert!(saver_desktop("Default"));
        for name in ["Winlogon", "ScreenSaver", "Screen-saver", "", "Other"] {
            assert!(!saver_desktop(name));
        }
        assert!(saver_image(r"C:\Windows\System32\scrnsave.SCR"));
        for image in ["wallpaper64.exe", "screen.scr.exe", "screen", ""] {
            assert!(!saver_image(image));
        }
        assert!(saver_window(WS_POPUP.0));
        assert!(!saver_window(WS_CHILD.0));
        assert!(!saver_window(WS_POPUP.0 | WS_CAPTION.0));
    }
}
