//! macOS native backend powered by `KettuRDBridge.swift`:
//! ScreenCaptureKit capture, VideoToolbox hardware H.264, ImageIO JPEG, CoreGraphics CGEvent input,
//! and TCC Screen Recording / Accessibility permissions.

#![cfg(target_os = "macos")]

use crate::encoder::{EncodedFrame, VideoEncoder};
use crate::keymap::{macos_modifier_flags, w3c_code_to_macos_keycode};
use crate::platform::{CaptureEvent, CaptureStream, InputResult, PlatformBackend, RawBgraFrame};
use rd_protocol::{
    build_avcc_config, CursorShape, DisplayInfo, MouseButton, MouseButtonAction, PermissionKind,
    PermissionsState, RemoteDesktopInputEvent,
};
use std::ffi::{c_char, c_void, CStr};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

type CaptureFrameCallback = extern "C" fn(
    user_data: *mut c_void,
    bgra_data: *const u8,
    width: u32,
    height: u32,
    stride: usize,
    timestamp_us: u64,
    status: i32,
);

type VTEncodedCallback = extern "C" fn(
    user_data: *mut c_void,
    avcc_ptr: *const u8,
    avcc_len: usize,
    sps_ptr: *const u8,
    sps_len: usize,
    pps_ptr: *const u8,
    pps_len: usize,
    is_keyframe: bool,
    is_hardware: bool,
);

extern "C" {
    fn kettu_rd_macos_init_main_thread();
    fn kettu_rd_macos_run_main_loop();
    fn kettu_rd_macos_stop_main_loop();

    fn kettu_rd_macos_free_string(ptr: *mut c_char);
    fn kettu_rd_macos_free_bytes(ptr: *mut u8);

    fn kettu_rd_macos_check_screen_recording() -> bool;
    fn kettu_rd_macos_check_accessibility() -> bool;
    fn kettu_rd_macos_request_screen_recording() -> bool;
    fn kettu_rd_macos_request_accessibility() -> bool;
    fn kettu_rd_macos_list_displays() -> *mut c_char;

    fn kettu_rd_macos_capture_create(
        display_id: u32,
        width: u32,
        height: u32,
        fps: u32,
        callback: CaptureFrameCallback,
        user_data: *mut c_void,
    ) -> *mut c_void;
    fn kettu_rd_macos_capture_reconfigure(
        handle: *mut c_void,
        display_id: u32,
        width: u32,
        height: u32,
        fps: u32,
    ) -> bool;
    fn kettu_rd_macos_capture_destroy(handle: *mut c_void);

    fn kettu_rd_macos_vt_create(
        width: u32,
        height: u32,
        fps: u32,
        bitrate_bps: u32,
        out_is_hardware: *mut bool,
    ) -> *mut c_void;
    fn kettu_rd_macos_vt_update_bitrate(handle: *mut c_void, bitrate_bps: u32);
    fn kettu_rd_macos_vt_encode_bgra(
        handle: *mut c_void,
        data: *const u8,
        width: u32,
        height: u32,
        stride: usize,
        timestamp_us: u64,
        force_keyframe: bool,
        callback: VTEncodedCallback,
        user_data: *mut c_void,
    ) -> bool;
    fn kettu_rd_macos_vt_destroy(handle: *mut c_void);

    fn kettu_rd_macos_encode_jpeg(
        bgra_data: *const u8,
        width: u32,
        height: u32,
        stride: usize,
        quality_percent: u8,
        out_len: *mut usize,
    ) -> *mut u8;

    fn kettu_rd_macos_cursor_state(
        display_id: u32,
        out_x: *mut f64,
        out_y: *mut f64,
        out_visible: *mut bool,
        out_shape: *mut u8,
    ) -> bool;
    fn kettu_rd_macos_mouse_move(
        display_id: u32,
        norm_x: f64,
        norm_y: f64,
        dragging_button: i32,
    ) -> bool;
    fn kettu_rd_macos_mouse_move_rel(
        display_id: u32,
        dx: f64,
        dy: f64,
        dragging_button: i32,
        out_norm_x: *mut f64,
        out_norm_y: *mut f64,
    ) -> bool;
    fn kettu_rd_macos_mouse_button(
        display_id: u32,
        button: u8,
        action: u8,
        has_pos: bool,
        norm_x: f64,
        norm_y: f64,
        modifier_flags: u64,
    ) -> bool;
    fn kettu_rd_macos_wheel(
        display_id: u32,
        delta_x: f64,
        delta_y: f64,
        has_pos: bool,
        norm_x: f64,
        norm_y: f64,
    ) -> bool;
    fn kettu_rd_macos_key(keycode: u16, action: u8, modifier_flags: u64) -> bool;
    fn kettu_rd_macos_text(utf16_ptr: *const u16, utf16_len: usize) -> bool;
}

/// Initializes AppKit accessory activation policy and captures `CFRunLoopGetMain()` on the OS main thread.
pub fn init_main_thread() {
    unsafe { kettu_rd_macos_init_main_thread() };
}

/// Blocks the macOS OS main thread pumping `CFRunLoopRunInMode` so `ScreenCaptureKit` XPC callbacks
/// and main-queue AppKit queries are serviced continuously until `stop_main_loop()` is called.
pub fn run_main_loop() {
    unsafe { kettu_rd_macos_run_main_loop() };
}

/// Signals `run_main_loop()` on the macOS OS main thread to exit cleanly.
pub fn stop_main_loop() {
    unsafe { kettu_rd_macos_stop_main_loop() };
}

/// VideoToolbox hardware H.264 encoder wrapper implementing `VideoEncoder`.
pub struct VideoToolboxH264Encoder {
    handle: *mut c_void,
    width: u32,
    height: u32,
    is_hardware: bool,
    last_avcc: Option<Vec<u8>>,
}

// Safety: `VideoToolboxH264Encoder` owns its `VTCompressionSession` exclusively and is only
// invoked sequentially from one viewer encoding task.
unsafe impl Send for VideoToolboxH264Encoder {}

impl VideoToolboxH264Encoder {
    pub fn new(width: u32, height: u32, fps: u32, bitrate_bps: u32) -> Option<Self> {
        let even_w = (width & !1).max(16);
        let even_h = (height & !1).max(16);
        let mut is_hw = false;
        let handle = unsafe { kettu_rd_macos_vt_create(even_w, even_h, fps, bitrate_bps, &mut is_hw) };
        if handle.is_null() {
            return None;
        }
        Some(Self {
            handle,
            width: even_w,
            height: even_h,
            is_hardware: is_hw,
            last_avcc: None,
        })
    }
}

impl Drop for VideoToolboxH264Encoder {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe { kettu_rd_macos_vt_destroy(self.handle) };
            self.handle = std::ptr::null_mut();
        }
    }
}

struct VtEncodeSlot {
    result: Option<EncodedFrame>,
}

extern "C" fn vt_encode_trampoline(
    user_data: *mut c_void,
    avcc_ptr: *const u8,
    avcc_len: usize,
    sps_ptr: *const u8,
    sps_len: usize,
    pps_ptr: *const u8,
    pps_len: usize,
    is_keyframe: bool,
    is_hardware: bool,
) {
    if user_data.is_null() || avcc_ptr.is_null() || avcc_len == 0 {
        return;
    }
    let slot = unsafe { &mut *(user_data as *mut VtEncodeSlot) };
    let sample = unsafe { std::slice::from_raw_parts(avcc_ptr, avcc_len) }.to_vec();
    let avcc_config = if !sps_ptr.is_null() && sps_len > 0 && !pps_ptr.is_null() && pps_len > 0 {
        let sps = unsafe { std::slice::from_raw_parts(sps_ptr, sps_len) };
        let pps = unsafe { std::slice::from_raw_parts(pps_ptr, pps_len) };
        build_avcc_config(sps, pps).ok()
    } else {
        None
    };
    slot.result = Some(EncodedFrame {
        avcc_config,
        payload: sample,
        is_keyframe,
        hardware_encoded: is_hardware,
    });
}

impl VideoEncoder for VideoToolboxH264Encoder {
    fn is_hardware(&self) -> bool {
        self.is_hardware
    }

    fn dimensions(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn update_bitrate(&mut self, bitrate_bps: u32) {
        unsafe { kettu_rd_macos_vt_update_bitrate(self.handle, bitrate_bps) };
    }

    fn encode_bgra(
        &mut self,
        bgra: &[u8],
        width: u32,
        height: u32,
        stride: usize,
        timestamp_us: u64,
        force_keyframe: bool,
    ) -> Result<Option<EncodedFrame>, String> {
        if width != self.width || height != self.height {
            return Err(format!(
                "VideoToolbox dimension mismatch: expected {}x{}, got {}x{}",
                self.width, self.height, width, height
            ));
        }
        let mut slot = VtEncodeSlot { result: None };
        let ok = unsafe {
            kettu_rd_macos_vt_encode_bgra(
                self.handle,
                bgra.as_ptr(),
                width,
                height,
                stride,
                timestamp_us,
                force_keyframe,
                vt_encode_trampoline,
                (&mut slot as *mut VtEncodeSlot).cast(),
            )
        };
        if !ok {
            return Err("VideoToolbox encode failed".into());
        }
        if let Some(mut frame) = slot.result {
            if let Some(cfg) = frame.avcc_config.as_ref() {
                self.last_avcc = Some(cfg.clone());
            } else if frame.is_keyframe {
                frame.avcc_config = self.last_avcc.clone();
            }
            Ok(Some(frame))
        } else {
            Ok(None)
        }
    }
}

/// Encodes BGRA directly via Apple ImageIO hardware/accelerated JPEG encoder, returning `None` on failure.
pub fn encode_jpeg_imageio(
    bgra: &[u8],
    width: u32,
    height: u32,
    stride: usize,
    quality: u8,
) -> Option<Vec<u8>> {
    let mut out_len: usize = 0;
    let ptr = unsafe {
        kettu_rd_macos_encode_jpeg(bgra.as_ptr(), width, height, stride, quality, &mut out_len)
    };
    if ptr.is_null() || out_len == 0 {
        return None;
    }
    let bytes = unsafe { std::slice::from_raw_parts(ptr, out_len) }.to_vec();
    unsafe { kettu_rd_macos_free_bytes(ptr) };
    Some(bytes)
}

/// ScreenCaptureKit live display capture stream.
struct MacOsCaptureStream {
    handle: *mut c_void,
    ctx_ptr: *mut CaptureCallbackCtx,
}

unsafe impl Send for MacOsCaptureStream {}

struct CaptureCallbackCtx {
    tx: mpsc::Sender<CaptureEvent>,
}

extern "C" fn capture_trampoline(
    user_data: *mut c_void,
    bgra_data: *const u8,
    width: u32,
    height: u32,
    stride: usize,
    timestamp_us: u64,
    status: i32,
) {
    if user_data.is_null() {
        return;
    }
    let ctx = unsafe { &*(user_data as *const CaptureCallbackCtx) };
    if status != 0 {
        let _ = ctx.tx.try_send(CaptureEvent::PermissionLost(
            "ScreenCaptureKit stream stopped or Screen Recording permission was revoked".into(),
        ));
        return;
    }
    if bgra_data.is_null() || width == 0 || height == 0 || stride < (width as usize) * 4 {
        return;
    }
    let byte_len = stride.saturating_mul(height as usize);
    let data = unsafe { std::slice::from_raw_parts(bgra_data, byte_len) }.to_vec();
    // Bounded channel (capacity 2): dropping newest when full ensures zero unbounded queue buildup.
    let _ = ctx.tx.try_send(CaptureEvent::Frame(RawBgraFrame {
        data,
        width,
        height,
        stride,
        timestamp_us,
        cursor_included: true,
    }));
}

impl CaptureStream for MacOsCaptureStream {
    fn reconfigure(&mut self, display_id: u32, width: u32, height: u32, fps: u32) -> Result<(), String> {
        let ok = unsafe {
            kettu_rd_macos_capture_reconfigure(self.handle, display_id, width, height, fps)
        };
        if ok {
            Ok(())
        } else {
            Err("ScreenCaptureKit reconfigure failed".into())
        }
    }
}

impl Drop for MacOsCaptureStream {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe { kettu_rd_macos_capture_destroy(self.handle) };
            self.handle = std::ptr::null_mut();
        }
        if !self.ctx_ptr.is_null() {
            unsafe { drop(Box::from_raw(self.ctx_ptr)) };
            self.ctx_ptr = std::ptr::null_mut();
        }
    }
}

/// Production macOS backend.
pub struct MacOsBackend {
    /// Tracks active held mouse button (`0=left`, `1=right`, `2=middle`) so subsequent move events
    /// post `.leftMouseDragged` / `.rightMouseDragged` / `.otherMouseDragged`.
    held_button: Arc<Mutex<Option<i32>>>,
    hardware_encoder_available: bool,
}

impl MacOsBackend {
    pub fn new() -> Self {
        let hw_probe = VideoToolboxH264Encoder::new(320, 180, 30, 500_000)
            .map(|enc| enc.is_hardware())
            .unwrap_or(false);
        Self {
            held_button: Arc::new(Mutex::new(None)),
            hardware_encoder_available: hw_probe,
        }
    }
}

fn shape_from_u8(v: u8) -> CursorShape {
    match v {
        1 => CursorShape::Ibeam,
        2 => CursorShape::PointingHand,
        3 => CursorShape::Crosshair,
        4 => CursorShape::ResizeHorizontal,
        5 => CursorShape::ResizeVertical,
        _ => CursorShape::Arrow,
    }
}

impl PlatformBackend for MacOsBackend {
    fn platform_name(&self) -> &'static str {
        "darwin"
    }

    fn hardware_encoder_available(&self) -> bool {
        self.hardware_encoder_available
    }

    fn probe_permissions(&self) -> PermissionsState {
        PermissionsState {
            screen_recording: unsafe { kettu_rd_macos_check_screen_recording() },
            accessibility: unsafe { kettu_rd_macos_check_accessibility() },
        }
    }

    fn request_permission(&self, permission: PermissionKind) -> (bool, PermissionsState) {
        let ok = match permission {
            PermissionKind::ScreenRecording => unsafe { kettu_rd_macos_request_screen_recording() },
            PermissionKind::Accessibility => unsafe { kettu_rd_macos_request_accessibility() },
        };
        (ok, self.probe_permissions())
    }

    fn list_displays(&self) -> Vec<DisplayInfo> {
        let ptr = unsafe { kettu_rd_macos_list_displays() };
        if ptr.is_null() {
            return Vec::new();
        }
        let json = unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned();
        unsafe { kettu_rd_macos_free_string(ptr) };
        serde_json::from_str(&json).unwrap_or_default()
    }

    fn start_capture(
        &self,
        display_id: u32,
        width: u32,
        height: u32,
        fps: u32,
    ) -> Result<(Box<dyn CaptureStream>, mpsc::Receiver<CaptureEvent>), String> {
        if !unsafe { kettu_rd_macos_check_screen_recording() } {
            return Err("Screen Recording permission not granted".into());
        }
        let (tx, rx) = mpsc::channel(2);
        let ctx_ptr = Box::into_raw(Box::new(CaptureCallbackCtx { tx }));
        let handle = unsafe {
            kettu_rd_macos_capture_create(
                display_id,
                width,
                height,
                fps,
                capture_trampoline,
                ctx_ptr.cast(),
            )
        };
        if handle.is_null() {
            unsafe { drop(Box::from_raw(ctx_ptr)) };
            return Err("Failed to start ScreenCaptureKit capture stream".into());
        }
        Ok((Box::new(MacOsCaptureStream { handle, ctx_ptr }), rx))
    }

    fn create_h264_encoder(
        &self,
        width: u32,
        height: u32,
        fps: u32,
        bitrate_bps: u32,
    ) -> Option<Box<dyn VideoEncoder>> {
        VideoToolboxH264Encoder::new(width, height, fps, bitrate_bps)
            .map(|enc| Box::new(enc) as Box<dyn VideoEncoder>)
    }

    fn encode_jpeg_fast(
        &self,
        bgra: &[u8],
        width: u32,
        height: u32,
        stride: usize,
        quality: u8,
    ) -> Option<Vec<u8>> {
        encode_jpeg_imageio(bgra, width, height, stride, quality)
    }

    fn cursor_state(&self, display_id: u32) -> Option<(f64, f64, bool, CursorShape)> {
        let mut x = 0.0;
        let mut y = 0.0;
        let mut visible = true;
        let mut shape = 0u8;
        let ok = unsafe {
            kettu_rd_macos_cursor_state(display_id, &mut x, &mut y, &mut visible, &mut shape)
        };
        if ok {
            Some((x, y, visible, shape_from_u8(shape)))
        } else {
            None
        }
    }

    fn inject_input(
        &self,
        display_id: u32,
        event: &RemoteDesktopInputEvent,
        map_primary_modifier: bool,
    ) -> InputResult {
        if !unsafe { kettu_rd_macos_check_accessibility() } {
            return InputResult::PermissionDenied("Accessibility permission not granted".into());
        }
        match event {
            RemoteDesktopInputEvent::MouseMove { x, y } => {
                let drag = self.held_button.lock().unwrap_or_else(|e| e.into_inner()).unwrap_or(-1);
                let _ = unsafe {
                    kettu_rd_macos_mouse_move(display_id, x.clamp(0.0, 1.0), y.clamp(0.0, 1.0), drag)
                };
                InputResult::Ok(None)
            }
            RemoteDesktopInputEvent::MouseMoveRel { dx, dy } => {
                let drag = self.held_button.lock().unwrap_or_else(|e| e.into_inner()).unwrap_or(-1);
                let mut nx = 0.0;
                let mut ny = 0.0;
                if unsafe {
                    kettu_rd_macos_mouse_move_rel(display_id, *dx, *dy, drag, &mut nx, &mut ny)
                } {
                    let (_, _, visible, shape) =
                        self.cursor_state(display_id).unwrap_or((nx, ny, true, CursorShape::Arrow));
                    InputResult::Ok(Some((nx, ny, visible, shape)))
                } else {
                    InputResult::Ok(None)
                }
            }
            RemoteDesktopInputEvent::MouseButton {
                button,
                action,
                x,
                y,
                modifiers,
            } => {
                let btn_u8: u8 = match button {
                    MouseButton::Left => 0,
                    MouseButton::Right => 1,
                    MouseButton::Middle => 2,
                };
                let act_u8: u8 = match action {
                    MouseButtonAction::Down => 0,
                    MouseButtonAction::Up => 1,
                    MouseButtonAction::Click => 2,
                    MouseButtonAction::DoubleClick => 3,
                };
                {
                    let mut held = self.held_button.lock().unwrap_or_else(|e| e.into_inner());
                    match action {
                        MouseButtonAction::Down => *held = Some(btn_u8 as i32),
                        MouseButtonAction::Up
                        | MouseButtonAction::Click
                        | MouseButtonAction::DoubleClick => {
                            if *held == Some(btn_u8 as i32) {
                                *held = None;
                            }
                        }
                    }
                }
                let has_pos = x.is_some() && y.is_some();
                let nx = x.unwrap_or(0.0).clamp(0.0, 1.0);
                let ny = y.unwrap_or(0.0).clamp(0.0, 1.0);
                let flags = macos_modifier_flags(modifiers, map_primary_modifier);
                let _ = unsafe {
                    kettu_rd_macos_mouse_button(display_id, btn_u8, act_u8, has_pos, nx, ny, flags)
                };
                InputResult::Ok(None)
            }
            RemoteDesktopInputEvent::Wheel {
                delta_x,
                delta_y,
                x,
                y,
            } => {
                let has_pos = x.is_some() && y.is_some();
                let nx = x.unwrap_or(0.0).clamp(0.0, 1.0);
                let ny = y.unwrap_or(0.0).clamp(0.0, 1.0);
                let _ = unsafe {
                    kettu_rd_macos_wheel(display_id, *delta_x, *delta_y, has_pos, nx, ny)
                };
                InputResult::Ok(None)
            }
            RemoteDesktopInputEvent::Key {
                code,
                action,
                modifiers,
            } => {
                if let Some(kc) = w3c_code_to_macos_keycode(code) {
                    let act_u8 = match action {
                        rd_protocol::KeyAction::Down => 0,
                        rd_protocol::KeyAction::Up => 1,
                        rd_protocol::KeyAction::Press => 2,
                    };
                    let flags = macos_modifier_flags(modifiers, map_primary_modifier);
                    let _ = unsafe { kettu_rd_macos_key(kc, act_u8, flags) };
                }
                InputResult::Ok(None)
            }
            RemoteDesktopInputEvent::Text { text } => {
                let utf16: Vec<u16> = text.encode_utf16().collect();
                if !utf16.is_empty() {
                    let _ = unsafe { kettu_rd_macos_text(utf16.as_ptr(), utf16.len()) };
                }
                InputResult::Ok(None)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rd_protocol::parse_avcc_config;

    fn synthetic_bgra(w: u32, h: u32, tick: u32) -> Vec<u8> {
        let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
        for y in 0..h as usize {
            for x in 0..w as usize {
                let off = (y * w as usize + x) * 4;
                buf[off] = ((x + tick as usize * 13) % 256) as u8;
                buf[off + 1] = ((y + tick as usize * 5) % 256) as u8;
                buf[off + 2] = (((x ^ y) + tick as usize * 17) % 256) as u8;
                buf[off + 3] = 255;
            }
        }
        buf
    }

    #[test]
    fn macos_videotoolbox_and_imageio_encode_smoke_test() {
        let w = 320u32;
        let h = 180u32;
        let stride = (w as usize) * 4;

        // Probing TCC and enumerating displays must NEVER crash even when TCC is denied,
        // and every enumerated display must carry a non-empty trimmed name.
        let backend = MacOsBackend::new();
        let _perms = backend.probe_permissions();
        let displays = backend.list_displays();
        for d in &displays {
            assert!(!d.name.trim().is_empty(), "display name must never be empty");
        }

        // Test VideoToolbox H.264 encoder (emits valid avcC + 4-byte BE AVCC keyframe & delta).
        if let Some(mut vt) = VideoToolboxH264Encoder::new(w, h, 30, 1_000_000) {
            let f1 = synthetic_bgra(w, h, 1);
            let e1 = vt
                .encode_bgra(&f1, w, h, stride, 1_000, true)
                .expect("VT keyframe")
                .expect("VT keyframe output");
            assert!(e1.is_keyframe);
            let avcc = e1.avcc_config.expect("VT avcC config");
            let parsed = parse_avcc_config(&avcc).expect("valid ISO 14496-15 avcC from VT");
            assert_eq!(parsed.length_size_bytes, 4);
            assert!(!parsed.sps_list.is_empty());
            assert!(!parsed.pps_list.is_empty());
            assert!(!e1.payload.is_empty());

            // Validate 4-byte BE AVCC sample structure.
            let first_nal_len = u32::from_be_bytes([
                e1.payload[0],
                e1.payload[1],
                e1.payload[2],
                e1.payload[3],
            ]) as usize;
            assert!(first_nal_len > 0 && 4 + first_nal_len <= e1.payload.len());

            vt.update_bitrate(600_000);
            let f2 = synthetic_bgra(w, h, 2);
            let e2 = vt
                .encode_bgra(&f2, w, h, stride, 34_333, false)
                .expect("VT delta")
                .expect("VT delta output");
            assert!(!e2.is_keyframe, "second VT frame should be delta (zero B-frames)");
            assert!(!e2.payload.is_empty());
        }

        // Test ImageIO JPEG encoder.
        let f3 = synthetic_bgra(w, h, 3);
        let jpg = encode_jpeg_imageio(&f3, w, h, stride, 75).expect("ImageIO JPEG");
        assert!(jpg.len() > 200);
        assert_eq!(&jpg[0..2], &[0xFF, 0xD8]);
        assert_eq!(&jpg[jpg.len() - 2..], &[0xFF, 0xD9]);
    }
}
