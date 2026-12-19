//! Session-N `LocalSystem` secure-desktop capture & input worker (`WinSta0\Winlogon` /
//! `Screen-saver`).
//!
//! Security & lifecycle invariants:
//! - Refuses to run unless the process token is `LocalSystem` AND `SessionId != 0`.
//! - Opens zero network sockets, creates zero windows, and runs zero Win32 message loops so
//!   `SetThreadDesktop` can attach cleanly to the active input desktop.
//! - Uses DXGI Desktop Duplication first (reusing `DxgiDupSession`) with an automatic GDI
//!   (`GetDC` + `CreateDIBSection` + `BitBlt(SRCCOPY | CAPTUREBLT)`) fallback when GPU drivers
//!   decline duplication on `WinSta0\Winlogon`.
//! - Exits cleanly and notifies the client with `WorkerControlMsg::DesktopReturnedToDefault` the
//!   moment the active input desktop returns to `Default` and the session is unlocked.
//! - Always releases all tracked synthetic keys/modifiers/mouse buttons via a Drop guard.

use super::auth::{self, SessionLockState};
use super::pipe_io::{self, OwnedHandle};
use super::protocol::{
    decode_client_payload, encode_worker_control, encode_worker_frame, ClientMsg, WorkerControlMsg,
    FRAME_META_LEN, MAX_PAYLOAD_LEN,
};
use crate::encoder::resize_bgra_if_needed;
use crate::win_input::WindowsInputTracker;
use rd_protocol::{CursorShape, MouseButton, MouseButtonAction, RemoteDesktopInputEvent};
use std::ffi::c_void;
use std::mem::{size_of, size_of_val};
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use windows::core::{s, w};
use windows::Win32::Foundation::{FreeLibrary, BOOL, GENERIC_ALL, HANDLE, HMODULE, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, GetDC,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, CAPTUREBLT, DIB_RGB_COLORS, HBITMAP,
    HDC, HGDIOBJ, ROP_CODE, SRCCOPY,
};
use windows::Win32::System::LibraryLoader::{
    GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32,
};
use windows::Win32::System::RemoteDesktop::WTS_CURRENT_SESSION;
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, GetThreadDesktop, GetUserObjectInformationW, OpenInputDesktop, SetThreadDesktop,
    DESKTOP_ACCESS_FLAGS, DESKTOP_CREATEWINDOW, DESKTOP_ENUMERATE, DESKTOP_HOOKCONTROL,
    DESKTOP_READOBJECTS, DESKTOP_SWITCHDESKTOP, DESKTOP_WRITEOBJECTS, HDESK, UOI_NAME,
};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, SetThreadDpiAwarenessContext,
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL,
    MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP,
    MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK,
    MOUSEEVENTF_WHEEL,
};
use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, WHEEL_DELTA};

const PIPE_CONNECT_TIMEOUT_MS: u32 = 5_000;
const MAX_BRIDGE_FPS: u32 = 20;
const MAX_CAPTURE_WIDTH: u32 = 7680;
const MAX_CAPTURE_HEIGHT: u32 = 4320;
const MAX_CAPTURE_PIXELS: u64 = ((MAX_PAYLOAD_LEN - FRAME_META_LEN) / 4) as u64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BridgeLifecycleDecision {
    /// Session is positively locked on a non-Default secure desktop; bridge may stream & inject.
    Continue,
    /// Session is unlocked and back on `Default`; exit cleanly and hand back to user-mode DXGI.
    ReturnToDefault,
    /// Session is not confirmed locked (e.g., unlocked UAC prompt on `Winlogon` or unknown WTS
    /// state) or is on `Default` unexpectedly; deny bridge to prevent silent UAC bypass.
    DenyUnlocked,
}

/// Enforces the worker-side lock-screen-only security boundary: capture and input injection are
/// permitted ONLY while WTS positively confirms `SessionLockState::Locked` AND the active input
/// desktop is NOT `"Default"`. Unlocked `Winlogon` desktops (UAC prompts) are always denied.
fn evaluate_bridge_state(
    desktop_name: &str,
    lock_state: SessionLockState,
) -> BridgeLifecycleDecision {
    let is_default = desktop_name.eq_ignore_ascii_case("Default");
    match lock_state {
        SessionLockState::Locked if !is_default => BridgeLifecycleDecision::Continue,
        SessionLockState::Unlocked if is_default => BridgeLifecycleDecision::ReturnToDefault,
        _ => BridgeLifecycleDecision::DenyUnlocked,
    }
}

/// Clamps lock-screen bridge capture rate to `1..=20` FPS to keep named-pipe bandwidth light and
/// crisp while streaming raw BGRA frames.
fn clamp_bridge_fps(fps: u32) -> u32 {
    fps.clamp(1, MAX_BRIDGE_FPS)
}

#[inline]
fn align_even_dim(dim: u32) -> u32 {
    (dim & !1).max(16)
}

/// Clamps client-supplied target dimensions to even bounds (`16..=7680` x `16..=4320`) and ensures
/// the raw BGRA buffer (`width * height * 4 + FRAME_META_LEN`) always fits within
/// `MAX_PAYLOAD_LEN`, preventing excessive `SYSTEM` allocations from oversized client requests.
fn clamp_capture_dimensions(width: u32, height: u32) -> (u32, u32) {
    let mut w = align_even_dim(width.min(MAX_CAPTURE_WIDTH));
    let mut h = align_even_dim(height.min(MAX_CAPTURE_HEIGHT));
    if (w as u64).saturating_mul(h as u64) > MAX_CAPTURE_PIXELS {
        let scale = (MAX_CAPTURE_PIXELS as f64 / (w as f64 * h as f64)).sqrt();
        w = align_even_dim(((w as f64 * scale).floor() as u32).min(MAX_CAPTURE_WIDTH));
        h = align_even_dim(((h as f64 * scale).floor() as u32).min(MAX_CAPTURE_HEIGHT));
        while (w as u64).saturating_mul(h as u64) > MAX_CAPTURE_PIXELS && (w > 16 || h > 16) {
            if w >= h && w > 16 {
                w -= 2;
            } else if h > 16 {
                h -= 2;
            } else {
                break;
            }
        }
    }
    (w, h)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct WorkerCaptureConfig {
    display_id: u32,
    width: u32,
    height: u32,
    fps: u32,
    dirty: bool,
}

impl WorkerCaptureConfig {
    fn new(display_id: u32, width: u32, height: u32, fps: u32) -> Self {
        let (w, h) = clamp_capture_dimensions(width, height);
        Self {
            display_id,
            width: w,
            height: h,
            fps: clamp_bridge_fps(fps),
            dirty: false,
        }
    }

    fn update(&mut self, display_id: u32, width: u32, height: u32, fps: u32) {
        let (w, h) = clamp_capture_dimensions(width, height);
        self.display_id = display_id;
        self.width = w;
        self.height = h;
        self.fps = clamp_bridge_fps(fps);
        self.dirty = true;
    }
}

/// Thread-safe wrapper around `pipe_io::OwnedHandle` so capture and input threads can share one
/// full-duplex named pipe handle.
struct SharedPipeHandle(OwnedHandle);

impl SharedPipeHandle {
    #[inline]
    fn raw(&self) -> HANDLE {
        self.0.raw()
    }
}

// Safety: Win32 named pipe kernel handles may be used concurrently from multiple threads; wire
// writes are serialized via `PipeWriter::write_lock`.
unsafe impl Send for SharedPipeHandle {}
unsafe impl Sync for SharedPipeHandle {}

#[derive(Clone)]
struct PipeWriter {
    pipe: Arc<SharedPipeHandle>,
    write_lock: Arc<Mutex<()>>,
}

impl PipeWriter {
    fn new(pipe: Arc<SharedPipeHandle>) -> Self {
        Self {
            pipe,
            write_lock: Arc::new(Mutex::new(())),
        }
    }

    fn write_wire(&self, bytes: &[u8]) -> Result<(), String> {
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        pipe_io::write_packet(self.pipe.raw(), bytes)
    }

    fn send_control(&self, msg: &WorkerControlMsg) -> Result<(), String> {
        let wire = encode_worker_control(msg)?;
        self.write_wire(&wire)
    }

    fn send_frame(
        &self,
        width: u32,
        height: u32,
        stride: u32,
        timestamp_us: u64,
        bgra: &[u8],
    ) -> Result<(), String> {
        let wire = encode_worker_frame(width, height, stride, timestamp_us, bgra)?;
        self.write_wire(&wire)
    }
}

// ---------------------------------------------------------------------------
// Win32 RAII guards
// ---------------------------------------------------------------------------

struct OwnedHdesk(HDESK);

impl OwnedHdesk {
    #[inline]
    fn raw(&self) -> HDESK {
        self.0
    }
}

impl Drop for OwnedHdesk {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            let _ = unsafe { CloseDesktop(self.0) };
        }
    }
}

struct OwnedHmodule(HMODULE);

impl Drop for OwnedHmodule {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            let _ = unsafe { FreeLibrary(self.0) };
        }
    }
}

struct ScreenDcGuard(HDC);

impl Drop for ScreenDcGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            let _ = unsafe { ReleaseDC(None, self.0) };
        }
    }
}

struct MemDcGuard(HDC);

impl Drop for MemDcGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            let _ = unsafe { DeleteDC(self.0) };
        }
    }
}

struct BitmapGuard(HBITMAP);

impl Drop for BitmapGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            let _ = unsafe { DeleteObject(HGDIOBJ(self.0 .0)) };
        }
    }
}

struct SelectObjectGuard {
    mem_dc: HDC,
    prev: HGDIOBJ,
}

impl Drop for SelectObjectGuard {
    fn drop(&mut self) {
        if !self.mem_dc.is_invalid() && !self.prev.is_invalid() {
            let _ = unsafe { SelectObject(self.mem_dc, self.prev) };
        }
    }
}

// ---------------------------------------------------------------------------
// Desktop & WTS session state helpers
// ---------------------------------------------------------------------------

/// Tracks a thread's currently attached input desktop handle so previous `HDESK` handles are
/// closed strictly AFTER `SetThreadDesktop` switches away from them, and the thread's original
/// desktop is restored on drop.
struct DesktopAttachment {
    initial_desk: Option<HDESK>,
    current: Option<OwnedHdesk>,
    current_name: String,
}

impl DesktopAttachment {
    fn new() -> Self {
        let initial_desk = unsafe { GetThreadDesktop(GetCurrentThreadId()) }.ok();
        Self {
            initial_desk,
            current: None,
            current_name: String::new(),
        }
    }
}

impl Drop for DesktopAttachment {
    fn drop(&mut self) {
        if let Some(orig) = self.initial_desk {
            if !orig.is_invalid() {
                if let Err(err) = unsafe { SetThreadDesktop(orig) } {
                    eprintln!(
                        "[kettu-remote-desktop-worker] failed to restore initial desktop: {err}"
                    );
                }
            }
        }
        // Best-effort close of the attached desktop handle after attempting to restore `orig`.
        self.current = None;
    }
}

fn query_desktop_name_for_handle(hdesk: HDESK) -> Result<String, String> {
    let mut buf = [0u16; 128];
    let mut needed = 0u32;
    unsafe {
        GetUserObjectInformationW(
            HANDLE(hdesk.0),
            UOI_NAME,
            Some(buf.as_mut_ptr().cast::<c_void>()),
            size_of_val(&buf) as u32,
            Some(&mut needed),
        )
        .map_err(|e| format!("GetUserObjectInformationW(UOI_NAME): {e}"))?;
    }
    let prefix = super::super::utf16_prefix(&buf);
    Ok(String::from_utf16_lossy(prefix))
}

fn query_input_desktop_name() -> Result<String, String> {
    let hdesk = unsafe { OpenInputDesktop(Default::default(), false, DESKTOP_READOBJECTS) }
        .map_err(|e| format!("OpenInputDesktop(READOBJECTS): {e}"))?;
    let owned = OwnedHdesk(hdesk);
    query_desktop_name_for_handle(owned.raw())
}

fn open_input_desktop_for_attach() -> Result<OwnedHdesk, String> {
    let primary = unsafe {
        OpenInputDesktop(
            Default::default(),
            false,
            DESKTOP_ACCESS_FLAGS(GENERIC_ALL.0),
        )
    };
    match primary {
        Ok(h) if !h.is_invalid() => Ok(OwnedHdesk(h)),
        _ => {
            let fallback_flags = DESKTOP_ACCESS_FLAGS(
                DESKTOP_READOBJECTS.0
                    | DESKTOP_WRITEOBJECTS.0
                    | DESKTOP_SWITCHDESKTOP.0
                    | DESKTOP_CREATEWINDOW.0
                    | DESKTOP_HOOKCONTROL.0
                    | DESKTOP_ENUMERATE.0,
            );
            let h = unsafe { OpenInputDesktop(Default::default(), false, fallback_flags) }
                .map_err(|e| format!("OpenInputDesktop(fallback): {e}"))?;
            if h.is_invalid() {
                return Err("OpenInputDesktop returned invalid handle".into());
            }
            Ok(OwnedHdesk(h))
        }
    }
}

/// Opens the current input desktop, queries its `UOI_NAME`, attaches the calling thread via
/// `SetThreadDesktop`, and safely closes the previously attached desktop handle.
fn attach_thread_to_input_desktop(state: &mut DesktopAttachment) -> Result<String, String> {
    let new_desk = open_input_desktop_for_attach()?;
    let name = query_desktop_name_for_handle(new_desk.raw())?;
    unsafe { SetThreadDesktop(new_desk.raw()) }
        .map_err(|e| format!("SetThreadDesktop({name}): {e}"))?;
    // Replace AFTER SetThreadDesktop succeeds so CloseDesktop runs on the old, detached handle.
    state.current = Some(new_desk);
    state.current_name = name.clone();
    Ok(name)
}

fn query_current_session_lock_state() -> SessionLockState {
    auth::query_session_lock_state(WTS_CURRENT_SESSION)
}

fn notify_desktop_returned(writer: &PipeWriter, returned_notified: &AtomicBool, stop: &AtomicBool) {
    if !returned_notified.swap(true, Ordering::AcqRel) {
        let _ = writer.send_control(&WorkerControlMsg::DesktopReturnedToDefault);
    }
    stop.store(true, Ordering::SeqCst);
    pipe_io::cancel_handle_io(writer.pipe.raw());
}

fn notify_bridge_denied(
    writer: &PipeWriter,
    returned_notified: &AtomicBool,
    stop: &AtomicBool,
    reason: &str,
) {
    if !returned_notified.swap(true, Ordering::AcqRel) {
        let _ = writer.send_control(&WorkerControlMsg::Error {
            message: reason.to_string(),
        });
    }
    stop.store(true, Ordering::SeqCst);
    pipe_io::cancel_handle_io(writer.pipe.raw());
}

fn enforce_bridge_state(
    desktop_name: &str,
    writer: &PipeWriter,
    returned_notified: &AtomicBool,
    stop: &AtomicBool,
) -> bool {
    match evaluate_bridge_state(desktop_name, query_current_session_lock_state()) {
        BridgeLifecycleDecision::Continue => true,
        BridgeLifecycleDecision::ReturnToDefault => {
            notify_desktop_returned(writer, returned_notified, stop);
            false
        }
        BridgeLifecycleDecision::DenyUnlocked => {
            notify_bridge_denied(
                writer,
                returned_notified,
                stop,
                "secure-desktop bridge stopped because session is no longer locked",
            );
            false
        }
    }
}

fn check_desktop_returned_and_notify(
    writer: &PipeWriter,
    returned_notified: &AtomicBool,
    stop: &AtomicBool,
) -> bool {
    match query_input_desktop_name() {
        Ok(name) => !enforce_bridge_state(&name, writer, returned_notified, stop),
        Err(_) => {
            if query_current_session_lock_state() != SessionLockState::Locked {
                notify_bridge_denied(
                    writer,
                    returned_notified,
                    stop,
                    "secure-desktop bridge stopped because session is no longer locked",
                );
                return true;
            }
            false
        }
    }
}

// ---------------------------------------------------------------------------
// GDI fallback capture & cursor emission
// ---------------------------------------------------------------------------

/// Captures the target display on the calling thread's currently attached desktop using GDI
/// (`GetDC(None)` -> `CreateCompatibleDC` -> top-down 32-bit BGRA `CreateDIBSection` ->
/// `BitBlt(SRCCOPY | CAPTUREBLT)` -> `GdiFlush`), resizing to `(target_w, target_h)` when needed.
fn capture_gdi_bgra(
    display_id: u32,
    target_w: u32,
    target_h: u32,
) -> Result<(Vec<u8>, u32), String> {
    let rect = super::super::display_rect_for(display_id);
    let src_w = (rect.right - rect.left).max(1) as u32;
    let src_h = (rect.bottom - rect.top).max(1) as u32;

    let raw_screen_dc = unsafe { GetDC(None) };
    if raw_screen_dc.is_invalid() {
        return Err("GetDC(None) returned null".into());
    }
    let screen_dc = ScreenDcGuard(raw_screen_dc);

    let raw_mem_dc = unsafe { CreateCompatibleDC(screen_dc.0) };
    if raw_mem_dc.is_invalid() {
        return Err("CreateCompatibleDC failed".into());
    }
    let mem_dc = MemDcGuard(raw_mem_dc);

    let bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: src_w as i32,
            // Negative height creates a top-down 32-bit BGRA DIB section.
            biHeight: -(src_h as i32),
            biPlanes: 1,
            biBitCount: 32,
            biCompression: 0, // BI_RGB
            biSizeImage: 0,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
        },
        ..Default::default()
    };

    let mut bits: *mut c_void = ptr::null_mut();
    let raw_bmp =
        unsafe { CreateDIBSection(screen_dc.0, &bmi, DIB_RGB_COLORS, &mut bits, None, 0) }
            .map_err(|e| format!("CreateDIBSection: {e}"))?;
    if raw_bmp.is_invalid() {
        return Err("CreateDIBSection returned invalid bitmap".into());
    }
    let bmp = BitmapGuard(raw_bmp);
    if bits.is_null() {
        return Err("CreateDIBSection returned null pixel pointer".into());
    }

    let mem_hdc = HDC(mem_dc.0 .0);
    let prev = unsafe { SelectObject(mem_hdc, HGDIOBJ(bmp.0 .0)) };
    if prev.is_invalid() || prev.0 == (-1isize as *mut c_void) {
        return Err("SelectObject(DIB) failed".into());
    }
    let _select_guard = SelectObjectGuard {
        mem_dc: mem_hdc,
        prev,
    };

    let capture_rop = ROP_CODE(SRCCOPY.0 | CAPTUREBLT.0);
    let blit_res = unsafe {
        BitBlt(
            mem_hdc,
            0,
            0,
            src_w as i32,
            src_h as i32,
            screen_dc.0,
            rect.left,
            rect.top,
            capture_rop,
        )
    };
    if blit_res.is_err() {
        unsafe {
            BitBlt(
                mem_hdc,
                0,
                0,
                src_w as i32,
                src_h as i32,
                screen_dc.0,
                rect.left,
                rect.top,
                SRCCOPY,
            )
        }
        .map_err(|e| format!("BitBlt: {e}"))?;
    }

    if !unsafe { GdiFlush() }.as_bool() {
        eprintln!("[kettu-remote-desktop-worker] GdiFlush reported incomplete batch");
    }

    let src_stride = (src_w as usize)
        .checked_mul(4)
        .ok_or_else(|| "GDI stride overflow".to_string())?;
    let byte_len = src_stride
        .checked_mul(src_h as usize)
        .ok_or_else(|| "GDI pixel buffer size overflow".to_string())?;
    let raw_pixels = unsafe { std::slice::from_raw_parts(bits as *const u8, byte_len) };

    let (bgra, out_stride) =
        resize_bgra_if_needed(raw_pixels, src_w, src_h, src_stride, target_w, target_h);
    Ok((bgra, out_stride as u32))
}

fn emit_cursor_if_changed(
    writer: &PipeWriter,
    last: &mut Option<(i32, i32, bool, CursorShape)>,
    x: f64,
    y: f64,
    visible: bool,
    shape: CursorShape,
) -> Result<(), String> {
    let qx = (x * 10_000.0).round() as i32;
    let qy = (y * 10_000.0).round() as i32;
    let key = (qx, qy, visible, shape);
    if *last != Some(key) {
        *last = Some(key);
        writer.send_control(&WorkerControlMsg::Cursor {
            x,
            y,
            visible,
            shape,
        })?;
    }
    Ok(())
}

fn emit_polled_cursor_if_changed(
    writer: &PipeWriter,
    display_rect: RECT,
    last: &mut Option<(i32, i32, bool, CursorShape)>,
) -> Result<(), String> {
    let mut pt = POINT::default();
    if unsafe { GetCursorPos(&mut pt) }.is_err() {
        return Ok(());
    }
    let w = (display_rect.right - display_rect.left).max(1) as f64;
    let h = (display_rect.bottom - display_rect.top).max(1) as f64;
    let nx = ((pt.x - display_rect.left) as f64 / w).clamp(0.0, 1.0);
    let ny = ((pt.y - display_rect.top) as f64 / h).clamp(0.0, 1.0);
    let (visible, shape) = super::super::query_cursor_shape(None);
    emit_cursor_if_changed(writer, last, nx, ny, visible, shape)
}

// ---------------------------------------------------------------------------
// Capture thread
// ---------------------------------------------------------------------------

fn run_capture_loop(
    writer: PipeWriter,
    cfg: Arc<Mutex<WorkerCaptureConfig>>,
    stop: Arc<AtomicBool>,
    returned_notified: Arc<AtomicBool>,
) {
    let _ = unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };

    let mut attachment = DesktopAttachment::new();
    let start = Instant::now();
    let mut current_display = cfg.lock().unwrap_or_else(|e| e.into_inner()).display_id;
    let mut dup: Option<super::super::DxgiDupSession> = None;
    let mut use_gdi_fallback = false;
    let mut dxgi_retry_after: Option<Instant> = None;
    let mut next_due = Instant::now();
    let mut last_sent_cursor: Option<(i32, i32, bool, CursorShape)> = None;

    while !stop.load(Ordering::Relaxed) {
        let (did, tw, th, fps_now, needs_reopen) = {
            let mut g = cfg.lock().unwrap_or_else(|e| e.into_inner());
            let reopen = g.dirty && g.display_id != current_display;
            g.dirty = false;
            (g.display_id, g.width, g.height, g.fps, reopen)
        };

        // Check active input desktop and WTS lock state on every tick; exit immediately if the
        // session unlocks (including unlocked UAC prompts) or returns to Default.
        match query_input_desktop_name() {
            Ok(name) => {
                if !enforce_bridge_state(&name, &writer, &returned_notified, &stop) {
                    break;
                }
                if attachment.current.is_none()
                    || !attachment.current_name.eq_ignore_ascii_case(&name)
                {
                    dup = None;
                    use_gdi_fallback = false;
                    dxgi_retry_after = None;
                    last_sent_cursor = None;
                    match attach_thread_to_input_desktop(&mut attachment) {
                        Ok(attached_name) => {
                            if !enforce_bridge_state(
                                &attached_name,
                                &writer,
                                &returned_notified,
                                &stop,
                            ) {
                                break;
                            }
                        }
                        Err(_) => {
                            std::thread::sleep(Duration::from_millis(50));
                            continue;
                        }
                    }
                }
            }
            Err(_) => {
                dup = None;
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
        }

        if needs_reopen {
            current_display = did;
            dup = None;
            use_gdi_fallback = false;
            dxgi_retry_after = None;
            last_sent_cursor = None;
        }

        if dup.is_none()
            && (!use_gdi_fallback
                || dxgi_retry_after
                    .map(|t| Instant::now() >= t)
                    .unwrap_or(false))
        {
            current_display = did;
            match super::super::DxgiDupSession::open(current_display) {
                Ok(session) => {
                    dup = Some(session);
                    use_gdi_fallback = false;
                    dxgi_retry_after = None;
                }
                Err(_) => {
                    use_gdi_fallback = true;
                    dxgi_retry_after = Some(Instant::now() + Duration::from_secs(5));
                }
            }
        }

        let frame_interval = Duration::from_micros(1_000_000 / fps_now.max(1) as u64);
        let display_rect = dup
            .as_ref()
            .map(|s| s.display_rect)
            .unwrap_or_else(|| super::super::display_rect_for(current_display));

        while !stop.load(Ordering::Relaxed) {
            let now = Instant::now();
            if now >= next_due {
                break;
            }
            if emit_polled_cursor_if_changed(&writer, display_rect, &mut last_sent_cursor).is_err()
            {
                stop.store(true, Ordering::SeqCst);
                pipe_io::cancel_handle_io(writer.pipe.raw());
                break;
            }
            let rem = next_due.saturating_duration_since(now);
            std::thread::sleep(rem.min(Duration::from_millis(10)));
        }

        if stop.load(Ordering::Relaxed) {
            break;
        }

        let ts_us = start.elapsed().as_micros() as u64;
        if let Some(ref mut session) = dup {
            let timeout_ms = (1000 / fps_now.max(1)).clamp(16, 100);
            match session.capture_once(timeout_ms, tw, th, ts_us, next_due) {
                Ok(outcome) => {
                    if check_desktop_returned_and_notify(&writer, &returned_notified, &stop) {
                        break;
                    }
                    if let Some(frame) = outcome.frame {
                        let now = Instant::now();
                        next_due = (next_due + frame_interval).max(now);
                        let write_res = frame.with_bgra(|bgra, stride| {
                            writer.send_frame(
                                frame.width,
                                frame.height,
                                stride as u32,
                                frame.timestamp_us,
                                bgra,
                            )
                        });
                        if let Some(Err(_)) = write_res {
                            stop.store(true, Ordering::SeqCst);
                            pipe_io::cancel_handle_io(writer.pipe.raw());
                            break;
                        }
                    }
                    if let Some((cx, cy, vis, shape)) = outcome.cursor {
                        if emit_cursor_if_changed(
                            &writer,
                            &mut last_sent_cursor,
                            cx,
                            cy,
                            vis,
                            shape,
                        )
                        .is_err()
                        {
                            stop.store(true, Ordering::SeqCst);
                            pipe_io::cancel_handle_io(writer.pipe.raw());
                            break;
                        }
                    } else if emit_polled_cursor_if_changed(
                        &writer,
                        display_rect,
                        &mut last_sent_cursor,
                    )
                    .is_err()
                    {
                        stop.store(true, Ordering::SeqCst);
                        pipe_io::cancel_handle_io(writer.pipe.raw());
                        break;
                    }
                }
                Err(_) => {
                    dup = None;
                    if check_desktop_returned_and_notify(&writer, &returned_notified, &stop) {
                        break;
                    }
                    let _ = attach_thread_to_input_desktop(&mut attachment);
                    use_gdi_fallback = true;
                    dxgi_retry_after = Some(Instant::now() + Duration::from_secs(2));
                    std::thread::sleep(Duration::from_millis(30));
                }
            }
        } else {
            match capture_gdi_bgra(current_display, tw, th) {
                Ok((bgra, stride)) => {
                    if check_desktop_returned_and_notify(&writer, &returned_notified, &stop) {
                        break;
                    }
                    let now = Instant::now();
                    next_due = (next_due + frame_interval).max(now);
                    if writer.send_frame(tw, th, stride, ts_us, &bgra).is_err() {
                        stop.store(true, Ordering::SeqCst);
                        pipe_io::cancel_handle_io(writer.pipe.raw());
                        break;
                    }
                    if emit_polled_cursor_if_changed(&writer, display_rect, &mut last_sent_cursor)
                        .is_err()
                    {
                        stop.store(true, Ordering::SeqCst);
                        pipe_io::cancel_handle_io(writer.pipe.raw());
                        break;
                    }
                }
                Err(_) => {
                    if check_desktop_returned_and_notify(&writer, &returned_notified, &stop) {
                        break;
                    }
                    let _ = attach_thread_to_input_desktop(&mut attachment);
                    std::thread::sleep(Duration::from_millis(50));
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Input command thread (`SendInput` + `SendSAS` + RAII input release)
// ---------------------------------------------------------------------------

/// Dispatches `INPUT` batches directly via `SendInput` on the input thread's currently attached
/// secure desktop. (Unlike `super::super::send_inputs`, this does NOT require `Default` desktop.)
fn send_worker_inputs(inputs: &[INPUT]) {
    if inputs.is_empty() {
        return;
    }
    unsafe {
        SendInput(inputs, size_of::<INPUT>() as i32);
    }
}

struct WorkerInputSession {
    attachment: DesktopAttachment,
    tracker: WindowsInputTracker,
}

impl WorkerInputSession {
    fn new() -> Self {
        Self {
            attachment: DesktopAttachment::new(),
            tracker: WindowsInputTracker::new(),
        }
    }

    fn release_tracked_inputs(&mut self) {
        let plan = self.tracker.release_all();
        if plan.is_empty() {
            return;
        }
        let mut batch = Vec::with_capacity(plan.key_ups.len() + plan.mouse_ups.len());
        for ev in plan.key_ups {
            batch.push(super::super::win_key_event_to_input(ev));
        }
        for button in plan.mouse_ups {
            let up_flag = match button {
                MouseButton::Left => MOUSEEVENTF_LEFTUP,
                MouseButton::Right => MOUSEEVENTF_RIGHTUP,
                MouseButton::Middle => MOUSEEVENTF_MIDDLEUP,
            };
            batch.push(super::super::mouse_input(0, 0, 0, up_flag));
        }
        send_worker_inputs(&batch);
    }

    fn inject_event(
        &mut self,
        display_id: u32,
        event: &RemoteDesktopInputEvent,
        map_primary_modifier: bool,
        writer: &PipeWriter,
    ) {
        let rect = super::super::display_rect_for(display_id);
        let w = (rect.right - rect.left).max(1) as f64;
        let h = (rect.bottom - rect.top).max(1) as f64;

        match event {
            RemoteDesktopInputEvent::MouseMove { x, y } => {
                let px = rect.left + (x.clamp(0.0, 1.0) * (w - 1.0)).round() as i32;
                let py = rect.top + (y.clamp(0.0, 1.0) * (h - 1.0)).round() as i32;
                let (ax, ay) = super::super::to_virtual_desktop_abs(px, py);
                send_worker_inputs(&[super::super::mouse_input(
                    ax,
                    ay,
                    0,
                    MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                )]);
            }
            RemoteDesktopInputEvent::MouseMoveRel { dx, dy } => {
                let mut pt = POINT::default();
                let _ = unsafe { GetCursorPos(&mut pt) };
                let px = (pt.x + dx.round() as i32).clamp(rect.left, rect.right - 1);
                let py = (pt.y + dy.round() as i32).clamp(rect.top, rect.bottom - 1);
                let (ax, ay) = super::super::to_virtual_desktop_abs(px, py);
                send_worker_inputs(&[super::super::mouse_input(
                    ax,
                    ay,
                    0,
                    MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                )]);
                let nx = ((px - rect.left) as f64 / w).clamp(0.0, 1.0);
                let ny = ((py - rect.top) as f64 / h).clamp(0.0, 1.0);
                let (visible, shape) = super::super::query_cursor_shape(None);
                let _ = writer.send_control(&WorkerControlMsg::Cursor {
                    x: nx,
                    y: ny,
                    visible,
                    shape,
                });
            }
            RemoteDesktopInputEvent::MouseButton {
                button,
                action,
                x,
                y,
                modifiers,
            } => {
                let key_plan = self.tracker.plan_mouse_button(
                    *button,
                    *action,
                    modifiers,
                    map_primary_modifier,
                );
                let mut batch =
                    Vec::with_capacity(key_plan.pre_keys.len() + key_plan.post_keys.len() + 5);
                for ev in key_plan.pre_keys {
                    batch.push(super::super::win_key_event_to_input(ev));
                }
                if let (Some(nx), Some(ny)) = (x, y) {
                    let px = rect.left + (nx.clamp(0.0, 1.0) * (w - 1.0)).round() as i32;
                    let py = rect.top + (ny.clamp(0.0, 1.0) * (h - 1.0)).round() as i32;
                    let (ax, ay) = super::super::to_virtual_desktop_abs(px, py);
                    batch.push(super::super::mouse_input(
                        ax,
                        ay,
                        0,
                        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                    ));
                }
                let (down_flag, up_flag) = match button {
                    MouseButton::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
                    MouseButton::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
                    MouseButton::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
                };
                match action {
                    MouseButtonAction::Down => {
                        batch.push(super::super::mouse_input(0, 0, 0, down_flag));
                    }
                    MouseButtonAction::Up => {
                        batch.push(super::super::mouse_input(0, 0, 0, up_flag));
                    }
                    MouseButtonAction::Click => {
                        batch.push(super::super::mouse_input(0, 0, 0, down_flag));
                        batch.push(super::super::mouse_input(0, 0, 0, up_flag));
                    }
                    MouseButtonAction::DoubleClick => {
                        batch.push(super::super::mouse_input(0, 0, 0, down_flag));
                        batch.push(super::super::mouse_input(0, 0, 0, up_flag));
                        batch.push(super::super::mouse_input(0, 0, 0, down_flag));
                        batch.push(super::super::mouse_input(0, 0, 0, up_flag));
                    }
                }
                for ev in key_plan.post_keys {
                    batch.push(super::super::win_key_event_to_input(ev));
                }
                send_worker_inputs(&batch);
            }
            RemoteDesktopInputEvent::Wheel {
                delta_x,
                delta_y,
                x,
                y,
            } => {
                let mut batch = Vec::new();
                if let (Some(nx), Some(ny)) = (x, y) {
                    let px = rect.left + (nx.clamp(0.0, 1.0) * (w - 1.0)).round() as i32;
                    let py = rect.top + (ny.clamp(0.0, 1.0) * (h - 1.0)).round() as i32;
                    let (ax, ay) = super::super::to_virtual_desktop_abs(px, py);
                    batch.push(super::super::mouse_input(
                        ax,
                        ay,
                        0,
                        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                    ));
                }
                if delta_y.abs() > 0.01 {
                    let amount = ((-delta_y) * (WHEEL_DELTA as f64) / 40.0)
                        .round()
                        .clamp(-12000.0, 12000.0) as i32;
                    batch.push(super::super::mouse_input(
                        0,
                        0,
                        amount as u32,
                        MOUSEEVENTF_WHEEL,
                    ));
                }
                if delta_x.abs() > 0.01 {
                    let amount = ((*delta_x) * (WHEEL_DELTA as f64) / 40.0)
                        .round()
                        .clamp(-12000.0, 12000.0) as i32;
                    batch.push(super::super::mouse_input(
                        0,
                        0,
                        amount as u32,
                        MOUSEEVENTF_HWHEEL,
                    ));
                }
                send_worker_inputs(&batch);
            }
            RemoteDesktopInputEvent::Key {
                code,
                action,
                modifiers,
            } => {
                let ops = self
                    .tracker
                    .plan_key(code, *action, modifiers, map_primary_modifier);
                if !ops.is_empty() {
                    let batch: Vec<INPUT> = ops
                        .into_iter()
                        .map(super::super::win_key_event_to_input)
                        .collect();
                    send_worker_inputs(&batch);
                }
            }
            RemoteDesktopInputEvent::Text { text } => {
                let pre_ops = self.tracker.plan_before_text();
                let mut batch = Vec::with_capacity(pre_ops.len() + text.len() * 2);
                for ev in pre_ops {
                    batch.push(super::super::win_key_event_to_input(ev));
                }
                for unit in text.encode_utf16() {
                    batch.push(super::super::key_input(0, unit, KEYEVENTF_UNICODE));
                    batch.push(super::super::key_input(
                        0,
                        unit,
                        KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                    ));
                }
                send_worker_inputs(&batch);
            }
        }
    }
}

impl Drop for WorkerInputSession {
    fn drop(&mut self) {
        // Runs before `self.attachment` drops, so releases dispatch on the attached desktop.
        self.release_tracked_inputs();
    }
}

/// Dynamically loads `sas.dll` strictly from `System32` and invokes `SendSAS(FALSE)`
/// (`AsUser = 0`) as `LocalSystem`.
fn invoke_send_sas() -> Result<(), String> {
    let hmod = unsafe { LoadLibraryExW(w!("sas.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32) }
        .map_err(|e| format!("LoadLibraryExW(sas.dll): {e}"))?;
    if hmod.is_invalid() {
        return Err("LoadLibraryExW(sas.dll) returned invalid HMODULE".into());
    }
    let module = OwnedHmodule(hmod);
    let proc = unsafe { GetProcAddress(module.0, s!("SendSAS")) }
        .ok_or_else(|| "GetProcAddress(SendSAS) returned null".to_string())?;
    type SendSasFn = unsafe extern "system" fn(BOOL);
    // Safety: `SendSAS` in `sas.dll` has ABI `VOID WINAPI SendSAS(BOOL AsUser)`.
    let send_sas: SendSasFn = unsafe { std::mem::transmute(proc) };
    unsafe { send_sas(BOOL(0)) };
    Ok(())
}

fn run_input_loop(
    pipe: Arc<SharedPipeHandle>,
    writer: PipeWriter,
    cfg: Arc<Mutex<WorkerCaptureConfig>>,
    stop: Arc<AtomicBool>,
    returned_notified: Arc<AtomicBool>,
) {
    let _ = unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    let mut session = WorkerInputSession::new();

    while !stop.load(Ordering::Relaxed) {
        let (tag, payload) = match pipe_io::read_packet(pipe.raw()) {
            Ok(pkt) => pkt,
            Err(_) => {
                stop.store(true, Ordering::SeqCst);
                break;
            }
        };
        let msg = match decode_client_payload(tag, &payload) {
            Ok(m) => m,
            Err(err) => {
                let _ = writer.send_control(&WorkerControlMsg::Error { message: err });
                stop.store(true, Ordering::SeqCst);
                break;
            }
        };

        match msg {
            ClientMsg::StartCapture {
                display_id,
                width,
                height,
                fps,
            }
            | ClientMsg::Reconfigure {
                display_id,
                width,
                height,
                fps,
            } => {
                let mut g = cfg.lock().unwrap_or_else(|e| e.into_inner());
                g.update(display_id, width, height, fps);
            }
            ClientMsg::InjectInput {
                display_id,
                event,
                map_primary_modifier,
            } => {
                let desktop_name = match attach_thread_to_input_desktop(&mut session.attachment) {
                    Ok(name) => name,
                    Err(_) => continue,
                };
                if !enforce_bridge_state(&desktop_name, &writer, &returned_notified, &stop) {
                    session.release_tracked_inputs();
                    break;
                }
                session.inject_event(display_id, &event, map_primary_modifier, &writer);
            }
            ClientMsg::ReleaseAllInputs => {
                let desktop_name = match attach_thread_to_input_desktop(&mut session.attachment) {
                    Ok(name) => name,
                    Err(_) => {
                        session.release_tracked_inputs();
                        continue;
                    }
                };
                session.release_tracked_inputs();
                if !enforce_bridge_state(&desktop_name, &writer, &returned_notified, &stop) {
                    break;
                }
            }
            ClientMsg::SendSas => {
                let desktop_name = match attach_thread_to_input_desktop(&mut session.attachment) {
                    Ok(name) => name,
                    Err(_) => continue,
                };
                if !enforce_bridge_state(&desktop_name, &writer, &returned_notified, &stop) {
                    session.release_tracked_inputs();
                    break;
                }
                // Only invoke Secure Attention Sequence while locked on Winlogon.
                if desktop_name.eq_ignore_ascii_case("Winlogon") {
                    if let Err(err) = invoke_send_sas() {
                        let _ = writer.send_control(&WorkerControlMsg::Error { message: err });
                    }
                }
            }
            ClientMsg::Stop => {
                stop.store(true, Ordering::SeqCst);
                pipe_io::cancel_handle_io(pipe.raw());
                break;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Public worker entry point
// ---------------------------------------------------------------------------

pub fn run_worker(pipe_name: &str) -> Result<(), String> {
    if !auth::is_current_process_system() {
        return Err("secure-desktop worker requires LocalSystem privileges".into());
    }
    let session_id = auth::current_process_session_id()?;
    if session_id == 0 {
        return Err("secure-desktop worker cannot run in Session 0".into());
    }

    let _ = unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };

    let owned = pipe_io::connect_pipe_client(pipe_name, PIPE_CONNECT_TIMEOUT_MS)?;
    auth::verify_pipe_server_is_system(owned.raw())?;
    let pipe = Arc::new(SharedPipeHandle(owned));
    let writer = PipeWriter::new(Arc::clone(&pipe));

    // Briefly retry querying the input desktop name in case a desktop transition is in progress.
    let mut desktop_name = None;
    let mut last_err = String::new();
    for attempt in 0..4 {
        match query_input_desktop_name() {
            Ok(name) => {
                desktop_name = Some(name);
                break;
            }
            Err(err) => {
                last_err = err;
                if attempt < 3 {
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
        }
    }
    let desktop_name = desktop_name.ok_or_else(|| {
        format!("failed to query active input desktop name in session {session_id}: {last_err}")
    })?;

    match evaluate_bridge_state(&desktop_name, query_current_session_lock_state()) {
        BridgeLifecycleDecision::Continue => {}
        BridgeLifecycleDecision::ReturnToDefault => {
            let _ = writer.send_control(&WorkerControlMsg::DesktopReturnedToDefault);
            return Ok(());
        }
        BridgeLifecycleDecision::DenyUnlocked => {
            let _ = writer.send_control(&WorkerControlMsg::Error {
                message: "secure-desktop bridge is only permitted while the session is locked"
                    .into(),
            });
            return Ok(());
        }
    }

    writer.send_control(&WorkerControlMsg::Hello {
        desktop_name: desktop_name.clone(),
        session_id,
    })?;

    // Wait for `ClientMsg::StartCapture` (handling `Stop` cleanly).
    let initial_cfg = loop {
        let (tag, payload) = pipe_io::read_packet(pipe.raw())?;
        let msg = decode_client_payload(tag, &payload)?;
        match msg {
            ClientMsg::StartCapture {
                display_id,
                width,
                height,
                fps,
            } => {
                if let Ok(name) = query_input_desktop_name() {
                    match evaluate_bridge_state(&name, query_current_session_lock_state()) {
                        BridgeLifecycleDecision::Continue => {}
                        BridgeLifecycleDecision::ReturnToDefault => {
                            let _ =
                                writer.send_control(&WorkerControlMsg::DesktopReturnedToDefault);
                            return Ok(());
                        }
                        BridgeLifecycleDecision::DenyUnlocked => {
                            let _ = writer.send_control(&WorkerControlMsg::Error {
                                message: "secure-desktop bridge is only permitted while the session is locked".into(),
                            });
                            return Ok(());
                        }
                    }
                }
                break WorkerCaptureConfig::new(display_id, width, height, fps);
            }
            ClientMsg::Stop => {
                return Ok(());
            }
            ClientMsg::ReleaseAllInputs
            | ClientMsg::Reconfigure { .. }
            | ClientMsg::InjectInput { .. }
            | ClientMsg::SendSas => {
                if let Ok(name) = query_input_desktop_name() {
                    match evaluate_bridge_state(&name, query_current_session_lock_state()) {
                        BridgeLifecycleDecision::Continue => {}
                        BridgeLifecycleDecision::ReturnToDefault => {
                            let _ =
                                writer.send_control(&WorkerControlMsg::DesktopReturnedToDefault);
                            return Ok(());
                        }
                        BridgeLifecycleDecision::DenyUnlocked => {
                            let _ = writer.send_control(&WorkerControlMsg::Error {
                                message: "secure-desktop bridge is only permitted while the session is locked".into(),
                            });
                            return Ok(());
                        }
                    }
                }
            }
        }
    };

    let stop = Arc::new(AtomicBool::new(false));
    let returned_notified = Arc::new(AtomicBool::new(false));
    let cfg = Arc::new(Mutex::new(initial_cfg));

    let cap_writer = writer.clone();
    let cap_cfg = Arc::clone(&cfg);
    let cap_stop = Arc::clone(&stop);
    let cap_returned = Arc::clone(&returned_notified);
    let capture_thread = std::thread::Builder::new()
        .name("kettu-rd-sd-capture".into())
        .spawn(move || {
            run_capture_loop(cap_writer, cap_cfg, cap_stop, cap_returned);
        })
        .map_err(|e| format!("failed to spawn secure-desktop capture thread: {e}"))?;

    let inp_pipe = Arc::clone(&pipe);
    let inp_writer = writer;
    let inp_cfg = cfg;
    let inp_stop = Arc::clone(&stop);
    let inp_returned = returned_notified;
    let input_thread = std::thread::Builder::new()
        .name("kettu-rd-sd-input".into())
        .spawn(move || {
            run_input_loop(inp_pipe, inp_writer, inp_cfg, inp_stop, inp_returned);
        })
        .map_err(|e| {
            stop.store(true, Ordering::SeqCst);
            pipe_io::cancel_handle_io(pipe.raw());
            format!("failed to spawn secure-desktop input thread: {e}")
        })?;

    let _ = input_thread.join();
    stop.store(true, Ordering::SeqCst);
    pipe_io::cancel_handle_io(pipe.raw());
    let _ = capture_thread.join();

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::RemoteDesktop::{
        WTSINFOEXW, WTS_SESSIONSTATE_LOCK, WTS_SESSIONSTATE_UNKNOWN, WTS_SESSIONSTATE_UNLOCK,
    };

    #[test]
    fn bridge_state_allows_only_locked_non_default_desktops() {
        // Locked secure desktops (Winlogon / Screen-saver) are allowed.
        assert_eq!(
            evaluate_bridge_state("Winlogon", SessionLockState::Locked),
            BridgeLifecycleDecision::Continue
        );
        assert_eq!(
            evaluate_bridge_state("Screen-saver", SessionLockState::Locked),
            BridgeLifecycleDecision::Continue
        );

        // Unlocked Default desktop returns cleanly to user-mode DXGI.
        for name in ["Default", "default", "DEFAULT"] {
            assert_eq!(
                evaluate_bridge_state(name, SessionLockState::Unlocked),
                BridgeLifecycleDecision::ReturnToDefault
            );
        }

        // Unlocked Winlogon (UAC prompt!) MUST be denied to prevent silent UAC bypass.
        assert_eq!(
            evaluate_bridge_state("Winlogon", SessionLockState::Unlocked),
            BridgeLifecycleDecision::DenyUnlocked
        );
        assert_eq!(
            evaluate_bridge_state("Screen-saver", SessionLockState::Unlocked),
            BridgeLifecycleDecision::DenyUnlocked
        );

        // Unknown lock state or Default-while-locked MUST be denied (fail closed).
        assert_eq!(
            evaluate_bridge_state("Winlogon", SessionLockState::Unknown),
            BridgeLifecycleDecision::DenyUnlocked
        );
        assert_eq!(
            evaluate_bridge_state("Default", SessionLockState::Locked),
            BridgeLifecycleDecision::DenyUnlocked
        );
        assert_eq!(
            evaluate_bridge_state("Default", SessionLockState::Unknown),
            BridgeLifecycleDecision::DenyUnlocked
        );
    }

    #[test]
    fn clamp_bridge_fps_bounds() {
        assert_eq!(clamp_bridge_fps(0), 1);
        assert_eq!(clamp_bridge_fps(1), 1);
        assert_eq!(clamp_bridge_fps(12), 12);
        assert_eq!(clamp_bridge_fps(20), 20);
        assert_eq!(clamp_bridge_fps(30), 20);
        assert_eq!(clamp_bridge_fps(60), 20);
        assert_eq!(clamp_bridge_fps(u32::MAX), 20);
    }

    #[test]
    fn worker_capture_config_clamps_oversized_and_odd_dimensions() {
        let mut cfg = WorkerCaptureConfig::new(1, 1921, 1081, 60);
        assert_eq!(cfg.display_id, 1);
        assert_eq!(cfg.width, 1920);
        assert_eq!(cfg.height, 1080);
        assert_eq!(cfg.fps, 20);
        assert!(!cfg.dirty);

        // Very small / odd / zero dimensions clamp to >= 16 even.
        cfg.update(2, 0, 15, 0);
        assert_eq!(cfg.display_id, 2);
        assert_eq!(cfg.width, 16);
        assert_eq!(cfg.height, 16);
        assert_eq!(cfg.fps, 1);
        assert!(cfg.dirty);

        // 4K fits within MAX_PAYLOAD_LEN and remains exact.
        cfg.update(3, 3840, 2160, 15);
        assert_eq!(cfg.width, 3840);
        assert_eq!(cfg.height, 2160);
        assert!(
            (cfg.width as u64) * (cfg.height as u64) * 4 + FRAME_META_LEN as u64
                <= MAX_PAYLOAD_LEN as u64
        );

        // Oversized 8K or u32::MAX requests are clamped to safe even bounds fitting MAX_PAYLOAD_LEN.
        for (req_w, req_h) in [(7680, 4320), (u32::MAX, u32::MAX), (100_000, 100_000)] {
            cfg.update(4, req_w, req_h, 20);
            assert!(cfg.width >= 16 && cfg.width <= MAX_CAPTURE_WIDTH && cfg.width % 2 == 0);
            assert!(cfg.height >= 16 && cfg.height <= MAX_CAPTURE_HEIGHT && cfg.height % 2 == 0);
            assert!(
                (cfg.width as u64) * (cfg.height as u64) * 4 + FRAME_META_LEN as u64
                    <= MAX_PAYLOAD_LEN as u64
            );
        }
    }

    #[test]
    fn session_info_lock_state_classification() {
        let make_info = |level: u32, session_id: u32, flags: u32| -> WTSINFOEXW {
            let mut info = WTSINFOEXW {
                Level: level,
                ..Default::default()
            };
            info.Data.WTSInfoExLevel1.SessionId = session_id;
            info.Data.WTSInfoExLevel1.SessionFlags = flags as i32;
            info
        };

        assert_eq!(
            auth::classify_session_lock_state(&make_info(1, 2, WTS_SESSIONSTATE_LOCK)),
            SessionLockState::Locked
        );
        assert_eq!(
            auth::classify_session_lock_state(&make_info(1, 2, WTS_SESSIONSTATE_UNLOCK)),
            SessionLockState::Unlocked
        );
        assert_eq!(
            auth::classify_session_lock_state(&make_info(1, 2, WTS_SESSIONSTATE_UNKNOWN)),
            SessionLockState::Unknown
        );
        assert_eq!(
            auth::classify_session_lock_state(&make_info(1, 0, WTS_SESSIONSTATE_LOCK)),
            SessionLockState::Unknown
        );
        assert_eq!(
            auth::classify_session_lock_state(&make_info(
                1,
                WTS_CURRENT_SESSION,
                WTS_SESSIONSTATE_LOCK
            )),
            SessionLockState::Unknown
        );
        assert_eq!(
            auth::classify_session_lock_state(&make_info(0, 2, WTS_SESSIONSTATE_LOCK)),
            SessionLockState::Unknown
        );
    }
}
