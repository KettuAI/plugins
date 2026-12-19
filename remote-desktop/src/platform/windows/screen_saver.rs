//! Best-effort dismissal of an ordinary screen saver. Never change the user's policy,
//! switch desktops, synthesize input, or terminate a process.

use crate::platform::ScreenSaverExit;
use std::mem::{size_of, size_of_val};
use windows::core::PWSTR;
use windows::Win32::Foundation::{CloseHandle, BOOL, HANDLE, HWND, LPARAM, WPARAM};
use windows::Win32::System::RemoteDesktop::{
    WTSActive, WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW,
    WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_UNLOCK,
};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, EnumDesktopWindows, GetUserObjectInformationW, OpenInputDesktop,
    DESKTOP_ACCESS_FLAGS, DESKTOP_READOBJECTS, DESKTOP_WRITEOBJECTS, HDESK, UOI_NAME,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowLongW, GetWindowThreadProcessId, IsWindowVisible, PostMessageW, SystemParametersInfoW,
    GWL_STYLE, SPI_GETSCREENSAVERRUNNING, SPI_GETSCREENSAVESECURE, SYSTEM_PARAMETERS_INFO_ACTION,
    WM_CLOSE, WS_CAPTION, WS_CHILD, WS_VISIBLE,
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

pub(super) fn ordinary_saver() -> bool {
    unprotected_saver(
        flag(SPI_GETSCREENSAVERRUNNING),
        flag(SPI_GETSCREENSAVESECURE),
    ) && active_and_unlocked()
}

fn saver_desktop(name: &str) -> bool {
    // KB 140723 also describes the dedicated, hyphenated screen saver desktop.
    // A matching name alone never authorizes a close request.
    name.eq_ignore_ascii_case("Default") || name.eq_ignore_ascii_case("Screen-saver")
}

fn saver_image(path: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("scr"))
}

fn saver_window(style: u32) -> bool {
    style & WS_VISIBLE.0 != 0 && style & WS_CHILD.0 == 0 && style & WS_CAPTION.0 != WS_CAPTION.0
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

struct InputDesktop {
    handle: HDESK,
    name: String,
}

impl Drop for InputDesktop {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseDesktop(self.handle);
        }
    }
}

impl InputDesktop {
    fn open() -> Option<Self> {
        let handle = unsafe {
            OpenInputDesktop(
                Default::default(),
                false,
                DESKTOP_ACCESS_FLAGS(DESKTOP_READOBJECTS.0 | DESKTOP_WRITEOBJECTS.0),
            )
        }
        .ok()?;
        let mut desktop = Self {
            handle,
            name: String::new(),
        };
        let mut buffer = [0u16; 64];
        unsafe {
            GetUserObjectInformationW(
                HANDLE(handle.0),
                UOI_NAME,
                Some(buffer.as_mut_ptr().cast()),
                size_of_val(&buffer) as u32,
                None,
            )
        }
        .ok()?;
        desktop.name = String::from_utf16(super::utf16_prefix(&buffer)).ok()?;
        saver_desktop(&desktop.name).then_some(desktop)
    }

    fn is_current(&self) -> bool {
        Self::open().is_some_and(|input| input.name.eq_ignore_ascii_case(&self.name))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct SaverWindow {
    hwnd: HWND,
    pid: u32,
}

fn window_owner(hwnd: HWND) -> Option<u32> {
    let mut pid = 0;
    unsafe {
        if !IsWindowVisible(hwnd).as_bool()
            || !saver_window(GetWindowLongW(hwnd, GWL_STYLE) as u32)
            || GetWindowThreadProcessId(hwnd, Some(&mut pid)) == 0
            || pid == 0
        {
            return None;
        }
    }
    Some(pid)
}

// Use the desktop handle for enumeration and post directly to the verified HWNDs.
// Never rebind a pooled worker to another desktop.
unsafe extern "system" fn collect_window(hwnd: HWND, data: LPARAM) -> BOOL {
    // EnumDesktopWindows invokes this callback synchronously.
    let windows = &mut *(data.0 as *mut Vec<HWND>);
    windows.push(hwnd);
    BOOL(1)
}

fn saver_windows(
    handles: Vec<HWND>,
    owner: impl Fn(HWND) -> Option<u32>,
    is_saver: impl Fn(u32) -> bool,
) -> Vec<SaverWindow> {
    handles
        .into_iter()
        .filter_map(|hwnd| {
            let pid = owner(hwnd)?;
            is_saver(pid).then_some(SaverWindow { hwnd, pid })
        })
        .collect()
}

fn close_windows(
    targets: &[SaverWindow],
    still_allowed: &dyn Fn() -> bool,
    still_ordinary: impl Fn() -> bool,
    owner: impl Fn(HWND) -> Option<u32>,
    mut post: impl FnMut(HWND),
) -> ScreenSaverExit {
    let mut requested = false;
    for target in targets {
        if !still_ordinary() {
            return ScreenSaverExit::Finished;
        }
        if owner(target.hwnd) != Some(target.pid) {
            continue;
        }
        if !still_allowed() {
            return if requested {
                ScreenSaverExit::Finished
            } else {
                ScreenSaverExit::Deferred
            };
        }
        post(target.hwnd);
        requested = true;
    }
    // Never replay a partial batch on a later desktop or after a grant change.
    if requested {
        ScreenSaverExit::Finished
    } else if !still_allowed() {
        ScreenSaverExit::Deferred
    } else {
        ScreenSaverExit::Retry
    }
}

pub(super) fn request_exit(still_allowed: &dyn Fn() -> bool) -> ScreenSaverExit {
    if !ordinary_saver() {
        return ScreenSaverExit::Finished;
    }
    let Some(desktop) = InputDesktop::open() else {
        eprintln!(
            "[kettu-remote-desktop] screen saver: skipped unavailable or unrecognized desktop"
        );
        return ScreenSaverExit::Finished;
    };
    let mut handles: Vec<HWND> = Vec::new();
    let result = unsafe {
        EnumDesktopWindows(
            desktop.handle,
            Some(collect_window),
            LPARAM(std::ptr::addr_of_mut!(handles) as isize),
        )
    };
    if let Err(error) = result {
        eprintln!("[kettu-remote-desktop] screen saver: enumeration failed: {error}");
        return ScreenSaverExit::Finished;
    }
    let targets = saver_windows(handles, window_owner, is_saver_process);
    close_windows(
        &targets,
        still_allowed,
        || ordinary_saver() && desktop.is_current(),
        window_owner,
        |hwnd| match unsafe { PostMessageW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0)) } {
            Ok(()) => eprintln!(
                "[kettu-remote-desktop] screen saver: close requested on {}",
                desktop.name
            ),
            Err(error) => eprintln!(
                "[kettu-remote-desktop] screen saver: WM_CLOSE failed on {} ({:#010x}): {error}",
                desktop.name,
                error.code().0 as u32,
            ),
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use windows::Win32::System::RemoteDesktop::{
        WTSDisconnected, WTS_SESSIONSTATE_LOCK, WTS_SESSIONSTATE_UNKNOWN,
    };
    use windows::Win32::UI::WindowsAndMessaging::WS_POPUP;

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
        assert!(saver_desktop("Screen-saver"));
        assert!(saver_desktop("screen-SAVER"));
        for name in [
            "Winlogon",
            "ScreenSaver",
            "",
            "Other",
            "Default ",
            "Screen-saver-2",
        ] {
            assert!(!saver_desktop(name));
        }
        assert!(saver_image(r"C:\Windows\System32\scrnsave.SCR"));
        for image in ["wallpaper64.exe", "screen.scr.exe", "screen", ""] {
            assert!(!saver_image(image));
        }
        assert!(saver_image(r"C:\Windows\System32\WPXSCR~1.SCR"));
    }

    fn window(n: usize) -> HWND {
        HWND(n as *mut _)
    }

    #[test]
    fn collects_all_visible_saver_windows_including_borderless_non_popups() {
        let visible = WS_VISIBLE.0;
        let styles = [
            visible | WS_POPUP.0,
            visible,
            visible | WS_CHILD.0,
            visible | WS_POPUP.0 | WS_CAPTION.0,
            WS_POPUP.0,
            visible,
        ];
        let targets = saver_windows(
            (1..=styles.len()).map(window).collect(),
            |hwnd| {
                let n = hwnd.0 as usize;
                saver_window(styles[n - 1]).then_some(if n == 6 { 42 } else { 21 })
            },
            |pid| {
                saver_image(if pid == 21 {
                    "WPXSCR~1.SCR"
                } else {
                    "renderer.exe"
                })
            },
        );
        assert_eq!(
            targets,
            vec![
                SaverWindow {
                    hwnd: window(1),
                    pid: 21
                },
                SaverWindow {
                    hwnd: window(2),
                    pid: 21
                },
            ]
        );
        let mut posted = Vec::new();
        let outcome = close_windows(
            &targets,
            &|| true,
            || true,
            |_| Some(21),
            |hwnd| posted.push(hwnd),
        );
        assert_eq!(outcome, ScreenSaverExit::Finished);
        assert_eq!(posted, [window(1), window(2)]);
    }

    #[test]
    fn rechecks_grant_desktop_and_owner_for_every_window() {
        let targets = [1, 2, 3].map(|n| SaverWindow {
            hwnd: window(n),
            pid: 21,
        });
        for lose_control in [true, false] {
            let active = Cell::new(true);
            let mut posted = Vec::new();
            let outcome = close_windows(
                &targets,
                &|| !lose_control || active.get(),
                || lose_control || active.get(),
                |hwnd| Some(if hwnd == window(1) { 99 } else { 21 }),
                |hwnd| {
                    posted.push(hwnd);
                    active.set(false);
                },
            );
            assert_eq!(posted, [window(2)]);
            assert_eq!(outcome, ScreenSaverExit::Finished);
        }
        let forbidden = |_| panic!("must not post");
        assert_eq!(
            close_windows(&targets, &|| false, || true, |_| Some(21), forbidden),
            ScreenSaverExit::Deferred
        );
        assert_eq!(
            close_windows(&targets, &|| true, || false, |_| Some(21), forbidden),
            ScreenSaverExit::Finished
        );
        assert_eq!(
            close_windows(&targets, &|| true, || true, |_| Some(99), forbidden),
            ScreenSaverExit::Retry
        );
        assert_eq!(
            close_windows(&[], &|| true, || true, |_| None, forbidden),
            ScreenSaverExit::Retry
        );
    }
}
