//! Observe only this process's desktop. No desktop switch, Windows sign-in UI,
//! authentication data, or privileged helper is involved.

use super::{status_frame, CaptureEvent, CapturedFrame};
use std::mem::size_of;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;
use windows::core::PWSTR;
use windows::Win32::Foundation::{BOOL, HANDLE};
use windows::Win32::System::RemoteDesktop::{
    WTSActive, WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW,
    WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK,
};
use windows::Win32::System::StationsAndDesktops::{
    GetThreadDesktop, GetUserObjectInformationW, UOI_IO, UOI_NAME,
};
use windows::Win32::System::Threading::GetCurrentThreadId;

pub(super) const RETRY: Duration = Duration::from_millis(250);

fn default_name(name: &[u16]) -> bool {
    const DEFAULT: &[u8] = b"Default";
    name.len() == DEFAULT.len()
        && name.iter().zip(DEFAULT).all(|(&unit, expected)| {
            u8::try_from(unit).is_ok_and(|byte| byte.eq_ignore_ascii_case(expected))
        })
}

/// Check the desktop already assigned to this thread. GetThreadDesktop
/// returns a borrowed handle. An inaccessible or unrecognized desktop is
/// never a valid target for remote input.
pub(super) fn default_is_input() -> bool {
    fn query() -> windows::core::Result<bool> {
        let desk = unsafe { GetThreadDesktop(GetCurrentThreadId())? };
        let mut name = [0u16; 16];
        let mut receives_input = BOOL::default();
        unsafe {
            GetUserObjectInformationW(
                HANDLE(desk.0),
                UOI_NAME,
                Some(name.as_mut_ptr().cast()),
                size_of::<[u16; 16]>() as u32,
                None,
            )?;
            if !default_name(super::utf16_prefix(&name)) {
                return Ok(false);
            }
            GetUserObjectInformationW(
                HANDLE(desk.0),
                UOI_IO,
                Some((&mut receives_input as *mut BOOL).cast()),
                size_of::<BOOL>() as u32,
                None,
            )?;
        }
        Ok(receives_input.as_bool())
    }
    query().unwrap_or(false)
}

/// Returns `true` ONLY when WTS positively confirms the current interactive session is locked.
pub(super) fn is_session_locked() -> bool {
    Status::current() == Status::Locked
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Status {
    Locked,
    Unavailable,
}

impl Status {
    fn from_session(info: &WTSINFOEXW) -> Self {
        if info.Level == 1 {
            // Level 1 selects the WTSInfoExLevel1 member of this union.
            let current = unsafe { &info.Data.WTSInfoExLevel1 };
            if current.SessionId != 0
                && current.SessionId != WTS_CURRENT_SESSION
                && current.SessionState == WTSActive
                && current.SessionFlags as u32 == WTS_SESSIONSTATE_LOCK
            {
                return Self::Locked;
            }
        }
        Self::Unavailable
    }

    /// DXGI access denied can also mean a screen saver, a UAC prompt or
    /// another desktop. Only positive WTS evidence warrants a lock label.
    fn current() -> Self {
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
                return Self::Unavailable;
            }
            let result = if len as usize >= size_of::<WTSINFOEXW>() {
                // WTS owns this aligned structure until WTSFreeMemory.
                Self::from_session(&*buffer.0.cast::<WTSINFOEXW>())
            } else {
                Self::Unavailable
            };
            WTSFreeMemory(buffer.0.cast());
            result
        }
    }
}

/// One status frame per transition or size change. The first real frame
/// after a wait cannot be lost to the ordinary lossy cursor/frame queue.
#[derive(Default)]
pub(super) struct DesktopStream {
    pub(super) revision: Arc<AtomicU64>,
    waiting: Option<(Status, u32, u32)>,
    has_frame: bool,
}

impl DesktopStream {
    pub(super) fn streaming(&self) -> bool {
        self.has_frame && self.waiting.is_none()
    }

    /// Forces the very next `frame()` call to use blocking delivery so a video source switch
    /// (e.g., `Default` DXGI <-> secure-desktop bridge) can never silently drop its first frame.
    pub(super) fn force_reliable_next_frame(&mut self) {
        self.has_frame = false;
    }

    pub(super) fn unavailable(
        &mut self,
        tx: &mpsc::Sender<CaptureEvent>,
        width: u32,
        height: u32,
        timestamp_us: u64,
    ) -> bool {
        self.suspend(tx, Status::current(), width, height, timestamp_us)
    }

    fn suspend(
        &mut self,
        tx: &mpsc::Sender<CaptureEvent>,
        status: Status,
        width: u32,
        height: u32,
        timestamp_us: u64,
    ) -> bool {
        let next = (status, width, height);
        if self.waiting == Some(next) {
            return !tx.is_closed();
        }
        // Close the input gate before drawing or waiting for queue space.
        let revision = self.revision.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
        if self.waiting.map(|s| s.0) != Some(status) {
            eprintln!("[kettu-remote-desktop] Windows desktop {status:?}; remote input suspended, retrying in 250 ms");
        }
        self.waiting = Some(next);
        let frame = status_frame::render(status, width, height, timestamp_us);
        tx.blocking_send(CaptureEvent::DesktopUnavailable { revision, frame })
            .is_ok()
    }

    pub(super) fn frame(
        &mut self,
        tx: &mpsc::Sender<CaptureEvent>,
        frame: Arc<CapturedFrame>,
    ) -> bool {
        if self.streaming() {
            return !matches!(
                tx.try_send(CaptureEvent::Frame(frame)),
                Err(mpsc::error::TrySendError::Closed(_))
            );
        }
        if tx.blocking_send(CaptureEvent::Frame(frame)).is_err() {
            return false;
        }
        if self.waiting.take().is_some() {
            eprintln!("[kettu-remote-desktop] Windows desktop available; DXGI capture resumed");
        }
        self.has_frame = true;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::RemoteDesktop::{
        WTSDisconnected, WTS_SESSIONSTATE_UNKNOWN, WTS_SESSIONSTATE_UNLOCK,
    };

    #[test]
    fn only_the_exact_default_desktop_name_is_accepted() {
        for name in ["Default", "default", "DEFAULT"] {
            assert!(default_name(&name.encode_utf16().collect::<Vec<_>>()));
        }
        for name in [
            "Winlogon",
            "Screen-saver",
            "Default2",
            "Default ",
            "Ｄefault",
            "",
        ] {
            assert!(!default_name(&name.encode_utf16().collect::<Vec<_>>()));
        }
    }

    #[test]
    fn reports_locked_only_for_a_known_active_locked_session() {
        for level in [0, 1, 2] {
            for id in [0, 3, WTS_CURRENT_SESSION] {
                for state in [WTSActive, WTSDisconnected] {
                    for flags in [
                        WTS_SESSIONSTATE_LOCK,
                        WTS_SESSIONSTATE_UNLOCK,
                        WTS_SESSIONSTATE_UNKNOWN,
                    ] {
                        let mut info = WTSINFOEXW {
                            Level: level,
                            ..Default::default()
                        };
                        let current = unsafe { &mut info.Data.WTSInfoExLevel1 };
                        current.SessionId = id;
                        current.SessionState = state;
                        current.SessionFlags = flags as i32;
                        let locked = level == 1
                            && id == 3
                            && state == WTSActive
                            && flags == WTS_SESSIONSTATE_LOCK;
                        assert_eq!(Status::from_session(&info) == Status::Locked, locked);
                    }
                }
            }
        }
    }

    #[test]
    fn observes_the_calling_thread_without_switching_desktops() {
        let thread = unsafe { GetCurrentThreadId() };
        let before = unsafe { GetThreadDesktop(thread) }.ok();
        let visible = default_is_input();
        let status = Status::current();
        assert_eq!(unsafe { GetThreadDesktop(thread) }.ok(), before);
        eprintln!("Default receives input: {visible}, unavailable label: {status:?}");
    }

    fn sample() -> Arc<CapturedFrame> {
        CapturedFrame::from_bgra(vec![0; 16 * 16 * 4], 16, 16, 64, 500, false, Some(true))
    }

    #[test]
    fn locked_start_is_quiet_until_a_change_and_recovers_on_the_same_channel() {
        let (tx, mut rx) = mpsc::channel(4);
        let mut desktop = DesktopStream::default();
        for tick in 0..100 {
            assert!(desktop.suspend(&tx, Status::Locked, 320, 180, tick));
        }
        assert_eq!(RETRY, Duration::from_millis(250));
        assert!(!desktop.streaming());
        let CaptureEvent::DesktopUnavailable { revision, frame } = rx.try_recv().unwrap() else {
            panic!()
        };
        assert_eq!(revision, 1);
        assert_eq!(desktop.revision.load(Ordering::Acquire), revision);
        assert_eq!(
            (frame.width, frame.height, frame.timestamp_us),
            (320, 180, 0)
        );
        assert!(rx.try_recv().is_err());
        assert!(desktop.suspend(&tx, Status::Locked, 180, 320, 120));
        assert!(desktop.suspend(&tx, Status::Unavailable, 180, 320, 121));
        for ts in [120, 121] {
            let CaptureEvent::DesktopUnavailable { frame, .. } = rx.try_recv().unwrap() else {
                panic!()
            };
            assert_eq!(
                (frame.width, frame.height, frame.timestamp_us),
                (180, 320, ts)
            );
        }
        assert!(desktop.frame(&tx, sample()));
        assert!(desktop.streaming());
        assert!(matches!(rx.try_recv(), Ok(CaptureEvent::Frame(_))));
        assert!(desktop.suspend(&tx, Status::Locked, 320, 180, 600));
        assert!(matches!(
            rx.try_recv(),
            Ok(CaptureEvent::DesktopUnavailable { revision: 4, .. })
        ));
        drop(rx);
        assert!(!desktop.suspend(&tx, Status::Locked, 320, 180, 700));
        assert!(!desktop.frame(&tx, sample()));
    }

    #[test]
    fn backpressure_cannot_drop_a_transition_or_the_first_recovered_frame() {
        let (tx, mut rx) = mpsc::channel(1);
        let mut desktop = DesktopStream::default();
        assert!(desktop.frame(&tx, sample()));
        let producer = std::thread::spawn(move || {
            assert!(desktop.suspend(&tx, Status::Locked, 320, 180, 501));
            assert!(desktop.frame(&tx, sample()));
        });
        assert!(matches!(rx.blocking_recv(), Some(CaptureEvent::Frame(_))));
        assert!(matches!(
            rx.blocking_recv(),
            Some(CaptureEvent::DesktopUnavailable { revision: 1, .. })
        ));
        assert!(matches!(rx.blocking_recv(), Some(CaptureEvent::Frame(_))));
        producer.join().unwrap();
    }
}
