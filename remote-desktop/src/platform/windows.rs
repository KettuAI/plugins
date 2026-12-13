//! Windows native backend using official Microsoft `windows` bindings:
//! - Multi-monitor DXGI Desktop Duplication (`IDXGIOutputDuplication`) with hardware dirty detection
//! - `SendInput` absolute virtual-desktop mouse, relative trackpad, wheel, W3C keycode, and
//!   atomic UTF-16 `KEYEVENTF_UNICODE` text injection (including surrogate pairs)
//! - Foreground window UIPI elevation integrity check (`notice { code: "uipi_blocked" }`)

#![cfg(target_os = "windows")]

use crate::encoder::resize_bgra_if_needed;
use crate::keymap::{w3c_code_to_windows_vk, windows_modifier_vks};
use crate::platform::{CaptureEvent, CaptureStream, InputResult, PlatformBackend, RawBgraFrame};
use rd_protocol::{
    CursorShape, DisplayInfo, KeyAction, MouseButton, MouseButtonAction, PermissionKind,
    PermissionsState, RemoteDesktopInputEvent,
};
use std::mem::size_of;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use windows::core::Interface;
use windows::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, HANDLE, POINT, RECT};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_UNKNOWN, D3D_FEATURE_LEVEL_11_0};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D,
    D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAP_READ, D3D11_MAPPED_SUBRESOURCE,
    D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter, IDXGIAdapter1, IDXGIFactory1, IDXGIOutput1,
    IDXGIOutputDuplication, IDXGIResource, DXGI_ERROR_ACCESS_LOST, DXGI_ERROR_NOT_FOUND,
    DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO,
};
use windows::Win32::Security::{
    GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
    KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
    MAPVK_VK_TO_VSC, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE,
    MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL,
    MOUSEINPUT, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetForegroundWindow, GetSystemMetrics, GetWindowThreadProcessId,
    SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, WHEEL_DELTA,
};

#[derive(Debug, Clone)]
struct WinDisplayRecord {
    info: DisplayInfo,
    adapter_idx: u32,
    output_idx: u32,
    rect: RECT,
}

fn enumerate_dxgi_displays() -> Vec<WinDisplayRecord> {
    let mut records = Vec::new();
    let factory: IDXGIFactory1 = match unsafe { CreateDXGIFactory1() } {
        Ok(f) => f,
        Err(_) => return records,
    };

    let mut adapter_idx = 0u32;
    loop {
        let adapter: IDXGIAdapter1 = match unsafe { factory.EnumAdapters1(adapter_idx) } {
            Ok(a) => a,
            Err(e) if e.code() == DXGI_ERROR_NOT_FOUND => break,
            Err(_) => break,
        };

        let mut output_idx = 0u32;
        loop {
            let output = match unsafe { adapter.EnumOutputs(output_idx) } {
                Ok(o) => o,
                Err(e) if e.code() == DXGI_ERROR_NOT_FOUND => break,
                Err(_) => break,
            };

            if let Ok(desc) = unsafe { output.GetDesc() } {
                if desc.AttachedToDesktop.as_bool() {
                    let rect = desc.DesktopCoordinates;
                    let width = (rect.right - rect.left).max(16) as u32;
                    let height = (rect.bottom - rect.top).max(16) as u32;
                    let primary = rect.left == 0 && rect.top == 0;
                    let name_len = desc
                        .DeviceName
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(desc.DeviceName.len());
                    let raw_name = String::from_utf16_lossy(&desc.DeviceName[..name_len]);
                    let display_id = ((adapter_idx + 1) << 16) | (output_idx + 1);
                    records.push(WinDisplayRecord {
                        info: DisplayInfo {
                            id: display_id,
                            index: 0,
                            name: if raw_name.is_empty() {
                                format!("Display {}", records.len() + 1)
                            } else {
                                raw_name
                            },
                            width,
                            height,
                            scale_factor: 1.0,
                            primary,
                        },
                        adapter_idx,
                        output_idx,
                        rect,
                    });
                }
            }
            output_idx += 1;
        }
        adapter_idx += 1;
    }

    records.sort_by(|a, b| {
        b.info
            .primary
            .cmp(&a.info.primary)
            .then_with(|| a.adapter_idx.cmp(&b.adapter_idx))
            .then_with(|| a.output_idx.cmp(&b.output_idx))
    });
    records.truncate(16);
    for (idx, rec) in records.iter_mut().enumerate() {
        rec.info.index = idx as u8;
    }
    records
}

struct WinCaptureConfig {
    display_id: u32,
    width: u32,
    height: u32,
    fps: u32,
    dirty: bool,
}

struct WindowsCaptureStream {
    stop: Arc<AtomicBool>,
    cfg: Arc<Mutex<WinCaptureConfig>>,
}

impl CaptureStream for WindowsCaptureStream {
    fn reconfigure(
        &mut self,
        display_id: u32,
        width: u32,
        height: u32,
        fps: u32,
    ) -> Result<(), String> {
        let mut g = self.cfg.lock().unwrap_or_else(|e| e.into_inner());
        g.display_id = display_id;
        g.width = (width & !1).max(16);
        g.height = (height & !1).max(16);
        g.fps = fps.clamp(1, 60);
        g.dirty = true;
        Ok(())
    }
}

impl Drop for WindowsCaptureStream {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

struct DxgiDupSession {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    duplication: IDXGIOutputDuplication,
    staging: Option<ID3D11Texture2D>,
    staging_w: u32,
    staging_h: u32,
}

impl DxgiDupSession {
    fn open(display_id: u32) -> Result<Self, String> {
        let displays = enumerate_dxgi_displays();
        let target = displays
            .iter()
            .find(|d| d.info.id == display_id)
            .or_else(|| displays.first())
            .ok_or_else(|| "No active DXGI displays found".to_string())?;

        let factory: IDXGIFactory1 =
            unsafe { CreateDXGIFactory1() }.map_err(|e| format!("CreateDXGIFactory1: {e}"))?;
        let adapter: IDXGIAdapter1 = unsafe { factory.EnumAdapters1(target.adapter_idx) }
            .map_err(|e| format!("EnumAdapters1: {e}"))?;
        let output = unsafe { adapter.EnumOutputs(target.output_idx) }
            .map_err(|e| format!("EnumOutputs: {e}"))?;
        let output1: IDXGIOutput1 = output
            .cast()
            .map_err(|e| format!("cast IDXGIOutput1: {e}"))?;

        let dxgi_adapter: IDXGIAdapter = adapter
            .cast()
            .map_err(|e| format!("cast IDXGIAdapter: {e}"))?;
        let feature_levels = [D3D_FEATURE_LEVEL_11_0];
        let mut device: Option<ID3D11Device> = None;
        let mut context: Option<ID3D11DeviceContext> = None;
        unsafe {
            D3D11CreateDevice(
                &dxgi_adapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                None,
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                Some(&feature_levels),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
            .map_err(|e| format!("D3D11CreateDevice: {e}"))?;
        }
        let device = device.ok_or_else(|| "D3D11CreateDevice returned null device".to_string())?;
        let context =
            context.ok_or_else(|| "D3D11CreateDevice returned null context".to_string())?;
        let duplication = unsafe { output1.DuplicateOutput(&device) }
            .map_err(|e| format!("IDXGIOutput1::DuplicateOutput: {e}"))?;

        Ok(Self {
            device,
            context,
            duplication,
            staging: None,
            staging_w: 0,
            staging_h: 0,
        })
    }

    fn ensure_staging(&mut self, src: &ID3D11Texture2D) -> Result<ID3D11Texture2D, String> {
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe { src.GetDesc(&mut desc) };
        if let Some(ref existing) = self.staging {
            if self.staging_w == desc.Width && self.staging_h == desc.Height {
                return Ok(existing.clone());
            }
        }
        desc.Usage = D3D11_USAGE_STAGING;
        desc.BindFlags = 0;
        desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        desc.MiscFlags = 0;
        desc.MipLevels = 1;
        desc.ArraySize = 1;

        let mut tex: Option<ID3D11Texture2D> = None;
        unsafe {
            self.device
                .CreateTexture2D(&desc, None, Some(&mut tex))
                .map_err(|e| format!("CreateTexture2D staging: {e}"))?;
        }
        let tex = tex.ok_or_else(|| "CreateTexture2D returned null".to_string())?;
        self.staging_w = desc.Width;
        self.staging_h = desc.Height;
        self.staging = Some(tex.clone());
        Ok(tex)
    }

    fn capture_once(
        &mut self,
        timeout_ms: u32,
        target_w: u32,
        target_h: u32,
        ts_us: u64,
    ) -> Result<Option<RawBgraFrame>, windows::core::Error> {
        let mut frame_info = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut resource: Option<IDXGIResource> = None;
        let hr = unsafe {
            self.duplication
                .AcquireNextFrame(timeout_ms, &mut frame_info, &mut resource)
        };
        if let Err(err) = hr {
            if err.code() == DXGI_ERROR_WAIT_TIMEOUT {
                return Ok(None);
            }
            return Err(err);
        }

        // Always release the DXGI frame before returning.
        struct ReleaseGuard<'a>(&'a IDXGIOutputDuplication);
        impl<'a> Drop for ReleaseGuard<'a> {
            fn drop(&mut self) {
                let _ = unsafe { self.0.ReleaseFrame() };
            }
        }
        let _guard = ReleaseGuard(&self.duplication);

        // Skip pointer-only metadata frames that did not update desktop pixels.
        if frame_info.LastPresentTime == 0 && frame_info.TotalMetadataBufferSize == 0 {
            return Ok(None);
        }

        let Some(res) = resource else {
            return Ok(None);
        };
        let src_tex: ID3D11Texture2D = res.cast()?;
        let staging = match self.ensure_staging(&src_tex) {
            Ok(t) => t,
            Err(_) => return Ok(None),
        };
        let src_w = self.staging_w;
        let src_h = self.staging_h;

        unsafe { self.context.CopyResource(&staging, &src_tex) };
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        unsafe {
            self.context
                .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
        }
        let row_pitch = mapped.RowPitch as usize;
        let byte_len = row_pitch.saturating_mul(src_h as usize);
        let raw_slice =
            unsafe { std::slice::from_raw_parts(mapped.pData as *const u8, byte_len) };
        let (resized, stride) =
            resize_bgra_if_needed(raw_slice, src_w, src_h, row_pitch, target_w, target_h);
        unsafe { self.context.Unmap(&staging, 0) };

        Ok(Some(RawBgraFrame {
            data: resized,
            width: target_w,
            height: target_h,
            stride,
            timestamp_us: ts_us,
            cursor_included: true,
        }))
    }
}

fn is_process_token_elevated(process_handle: HANDLE) -> Option<bool> {
    let mut token = HANDLE::default();
    unsafe {
        if OpenProcessToken(process_handle, TOKEN_QUERY, &mut token).is_err() {
            return None;
        }
    }
    let mut elevation = TOKEN_ELEVATION::default();
    let mut ret_len = 0u32;
    let res = unsafe {
        GetTokenInformation(
            token,
            TokenElevation,
            Some((&mut elevation as *mut TOKEN_ELEVATION).cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        )
    };
    let _ = unsafe { CloseHandle(token) };
    res.ok().map(|_| elevation.TokenIsElevated != 0)
}

fn is_foreground_uipi_blocked(self_elevated: bool) -> bool {
    if self_elevated {
        return false;
    }
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return false;
    }
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if pid == 0 {
        return false;
    }
    match unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) } {
        Ok(proc_handle) => {
            let elevated = is_process_token_elevated(proc_handle).unwrap_or(false);
            let _ = unsafe { CloseHandle(proc_handle) };
            elevated
        }
        Err(err) => err.code() == ERROR_ACCESS_DENIED.to_hresult(),
    }
}

fn display_rect_for(display_id: u32) -> RECT {
    let displays = enumerate_dxgi_displays();
    displays
        .iter()
        .find(|d| d.info.id == display_id)
        .or_else(|| displays.first())
        .map(|d| d.rect)
        .unwrap_or(RECT {
            left: 0,
            top: 0,
            right: unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) }.max(1),
            bottom: unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) }.max(1),
        })
}

fn to_virtual_desktop_abs(px: i32, py: i32) -> (i32, i32) {
    let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
    let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
    let vw = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) }.max(2);
    let vh = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) }.max(2);
    let ax = (((px - vx) as i64 * 65535) / (vw - 1) as i64).clamp(0, 65535) as i32;
    let ay = (((py - vy) as i64 * 65535) / (vh - 1) as i64).clamp(0, 65535) as i32;
    (ax, ay)
}

fn mouse_input(dx: i32, dy: i32, mouse_data: u32, flags: windows::Win32::UI::Input::KeyboardAndMouse::MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: mouse_data,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn key_input(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send_inputs(inputs: &[INPUT]) {
    if inputs.is_empty() {
        return;
    }
    unsafe {
        SendInput(inputs, size_of::<INPUT>() as i32);
    }
}

/// Production Windows native backend.
pub struct WindowsBackend {
    self_elevated: bool,
}

impl WindowsBackend {
    pub fn new() -> Self {
        let _ = unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        let self_elevated =
            is_process_token_elevated(unsafe { GetCurrentProcess() }).unwrap_or(false);
        Self { self_elevated }
    }
}

impl PlatformBackend for WindowsBackend {
    fn platform_name(&self) -> &'static str {
        "win32"
    }

    fn hardware_encoder_available(&self) -> bool {
        // Windows encoding uses bundled OpenH264 software H.264 (zero driver fragility).
        false
    }

    fn probe_permissions(&self) -> PermissionsState {
        PermissionsState {
            screen_recording: true,
            accessibility: true,
        }
    }

    fn request_permission(&self, _permission: PermissionKind) -> (bool, PermissionsState) {
        (true, self.probe_permissions())
    }

    fn list_displays(&self) -> Vec<DisplayInfo> {
        enumerate_dxgi_displays().into_iter().map(|r| r.info).collect()
    }

    fn start_capture(
        &self,
        display_id: u32,
        width: u32,
        height: u32,
        fps: u32,
    ) -> Result<(Box<dyn CaptureStream>, mpsc::Receiver<CaptureEvent>), String> {
        let stop = Arc::new(AtomicBool::new(false));
        let cfg = Arc::new(Mutex::new(WinCaptureConfig {
            display_id,
            width: (width & !1).max(16),
            height: (height & !1).max(16),
            fps: fps.clamp(1, 60),
            dirty: false,
        }));
        let (tx, rx) = mpsc::channel(2);

        let stop_bg = Arc::clone(&stop);
        let cfg_bg = Arc::clone(&cfg);
        std::thread::Builder::new()
            .name("kettu-rd-dxgi".into())
            .spawn(move || {
                let start = Instant::now();
                let mut current_display = display_id;
                let mut dup: Option<DxgiDupSession> = DxgiDupSession::open(current_display).ok();

                while !stop_bg.load(Ordering::Relaxed) {
                    let (did, tw, th, fps_now, needs_reopen) = {
                        let mut g = cfg_bg.lock().unwrap_or_else(|e| e.into_inner());
                        let reopen = g.dirty && g.display_id != current_display;
                        g.dirty = false;
                        (g.display_id, g.width, g.height, g.fps, reopen)
                    };
                    if needs_reopen || dup.is_none() {
                        current_display = did;
                        dup = DxgiDupSession::open(current_display).ok();
                        if dup.is_none() {
                            std::thread::sleep(Duration::from_millis(250));
                            continue;
                        }
                    }

                    let timeout_ms = (1000 / fps_now.max(1)).clamp(16, 100);
                    let ts_us = start.elapsed().as_micros() as u64;
                    if let Some(ref mut session) = dup {
                        match session.capture_once(timeout_ms, tw, th, ts_us) {
                            Ok(Some(frame)) => {
                                let _ = tx.try_send(CaptureEvent::Frame(frame));
                            }
                            Ok(None) => {}
                            Err(err) if err.code() == DXGI_ERROR_ACCESS_LOST => {
                                dup = None;
                                std::thread::sleep(Duration::from_millis(120));
                            }
                            Err(_) => {
                                dup = None;
                                std::thread::sleep(Duration::from_millis(200));
                            }
                        }
                    }
                }
            })
            .map_err(|e| format!("failed to spawn DXGI capture thread: {e}"))?;

        Ok((Box::new(WindowsCaptureStream { stop, cfg }), rx))
    }

    fn cursor_state(&self, display_id: u32) -> Option<(f64, f64, bool, CursorShape)> {
        let mut pt = POINT::default();
        if unsafe { GetCursorPos(&mut pt) }.is_err() {
            return None;
        }
        let rect = display_rect_for(display_id);
        let w = (rect.right - rect.left).max(1) as f64;
        let h = (rect.bottom - rect.top).max(1) as f64;
        let nx = ((pt.x - rect.left) as f64 / w).clamp(0.0, 1.0);
        let ny = ((pt.y - rect.top) as f64 / h).clamp(0.0, 1.0);
        Some((nx, ny, true, CursorShape::Arrow))
    }

    fn inject_input(
        &self,
        display_id: u32,
        event: &RemoteDesktopInputEvent,
        map_primary_modifier: bool,
    ) -> InputResult {
        if is_foreground_uipi_blocked(self.self_elevated) {
            return InputResult::UipiBlocked(
                "An elevated administrator window is in the foreground and blocks user-level input injection (UIPI).".into(),
            );
        }

        let rect = display_rect_for(display_id);
        let w = (rect.right - rect.left).max(1) as f64;
        let h = (rect.bottom - rect.top).max(1) as f64;

        match event {
            RemoteDesktopInputEvent::MouseMove { x, y } => {
                let px = rect.left + (x.clamp(0.0, 1.0) * (w - 1.0)).round() as i32;
                let py = rect.top + (y.clamp(0.0, 1.0) * (h - 1.0)).round() as i32;
                let (ax, ay) = to_virtual_desktop_abs(px, py);
                send_inputs(&[mouse_input(
                    ax,
                    ay,
                    0,
                    MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                )]);
                InputResult::Ok(None)
            }
            RemoteDesktopInputEvent::MouseMoveRel { dx, dy } => {
                let mut pt = POINT::default();
                let _ = unsafe { GetCursorPos(&mut pt) };
                let px = (pt.x + dx.round() as i32).clamp(rect.left, rect.right - 1);
                let py = (pt.y + dy.round() as i32).clamp(rect.top, rect.bottom - 1);
                let (ax, ay) = to_virtual_desktop_abs(px, py);
                send_inputs(&[mouse_input(
                    ax,
                    ay,
                    0,
                    MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                )]);
                let nx = ((px - rect.left) as f64 / w).clamp(0.0, 1.0);
                let ny = ((py - rect.top) as f64 / h).clamp(0.0, 1.0);
                InputResult::Ok(Some((nx, ny, true, CursorShape::Arrow)))
            }
            RemoteDesktopInputEvent::MouseButton {
                button,
                action,
                x,
                y,
                modifiers,
            } => {
                let mut batch = Vec::new();
                let mod_vks = windows_modifier_vks(modifiers, map_primary_modifier);
                for &vk in &mod_vks {
                    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
                    batch.push(key_input(vk, scan, KEYBD_EVENT_FLAGS(0)));
                }
                if let (Some(nx), Some(ny)) = (x, y) {
                    let px = rect.left + (nx.clamp(0.0, 1.0) * (w - 1.0)).round() as i32;
                    let py = rect.top + (ny.clamp(0.0, 1.0) * (h - 1.0)).round() as i32;
                    let (ax, ay) = to_virtual_desktop_abs(px, py);
                    batch.push(mouse_input(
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
                    MouseButtonAction::Down => batch.push(mouse_input(0, 0, 0, down_flag)),
                    MouseButtonAction::Up => batch.push(mouse_input(0, 0, 0, up_flag)),
                    MouseButtonAction::Click => {
                        batch.push(mouse_input(0, 0, 0, down_flag));
                        batch.push(mouse_input(0, 0, 0, up_flag));
                    }
                    MouseButtonAction::DoubleClick => {
                        batch.push(mouse_input(0, 0, 0, down_flag));
                        batch.push(mouse_input(0, 0, 0, up_flag));
                        batch.push(mouse_input(0, 0, 0, down_flag));
                        batch.push(mouse_input(0, 0, 0, up_flag));
                    }
                }
                for &vk in mod_vks.iter().rev() {
                    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
                    batch.push(key_input(vk, scan, KEYEVENTF_KEYUP));
                }
                send_inputs(&batch);
                InputResult::Ok(None)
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
                    let (ax, ay) = to_virtual_desktop_abs(px, py);
                    batch.push(mouse_input(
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
                    batch.push(mouse_input(0, 0, amount as u32, MOUSEEVENTF_WHEEL));
                }
                if delta_x.abs() > 0.01 {
                    let amount = ((*delta_x) * (WHEEL_DELTA as f64) / 40.0)
                        .round()
                        .clamp(-12000.0, 12000.0) as i32;
                    batch.push(mouse_input(0, 0, amount as u32, MOUSEEVENTF_HWHEEL));
                }
                send_inputs(&batch);
                InputResult::Ok(None)
            }
            RemoteDesktopInputEvent::Key {
                code,
                action,
                modifiers,
            } => {
                if let Some(spec) = w3c_code_to_windows_vk(code) {
                    let mut batch = Vec::new();
                    let mod_vks = windows_modifier_vks(modifiers, map_primary_modifier);
                    let scan = unsafe { MapVirtualKeyW(spec.vk as u32, MAPVK_VK_TO_VSC) } as u16;
                    let ext = if spec.extended {
                        KEYEVENTF_EXTENDEDKEY
                    } else {
                        KEYBD_EVENT_FLAGS(0)
                    };
                    match action {
                        KeyAction::Down => {
                            for &mvk in &mod_vks {
                                let ms = unsafe { MapVirtualKeyW(mvk as u32, MAPVK_VK_TO_VSC) } as u16;
                                batch.push(key_input(mvk, ms, KEYBD_EVENT_FLAGS(0)));
                            }
                            batch.push(key_input(spec.vk, scan, ext));
                        }
                        KeyAction::Up => {
                            batch.push(key_input(spec.vk, scan, ext | KEYEVENTF_KEYUP));
                            for &mvk in mod_vks.iter().rev() {
                                let ms = unsafe { MapVirtualKeyW(mvk as u32, MAPVK_VK_TO_VSC) } as u16;
                                batch.push(key_input(mvk, ms, KEYEVENTF_KEYUP));
                            }
                        }
                        KeyAction::Press => {
                            for &mvk in &mod_vks {
                                let ms = unsafe { MapVirtualKeyW(mvk as u32, MAPVK_VK_TO_VSC) } as u16;
                                batch.push(key_input(mvk, ms, KEYBD_EVENT_FLAGS(0)));
                            }
                            batch.push(key_input(spec.vk, scan, ext));
                            batch.push(key_input(spec.vk, scan, ext | KEYEVENTF_KEYUP));
                            for &mvk in mod_vks.iter().rev() {
                                let ms = unsafe { MapVirtualKeyW(mvk as u32, MAPVK_VK_TO_VSC) } as u16;
                                batch.push(key_input(mvk, ms, KEYEVENTF_KEYUP));
                            }
                        }
                    }
                    send_inputs(&batch);
                }
                InputResult::Ok(None)
            }
            RemoteDesktopInputEvent::Text { text } => {
                let mut batch = Vec::new();
                for unit in text.encode_utf16() {
                    batch.push(key_input(0, unit, KEYEVENTF_UNICODE));
                    batch.push(key_input(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                }
                send_inputs(&batch);
                InputResult::Ok(None)
            }
        }
    }
}
