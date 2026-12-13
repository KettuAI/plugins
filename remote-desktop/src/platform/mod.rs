//! Platform backend abstraction unifying macOS (ScreenCaptureKit + VideoToolbox + CGEvent),
//! Windows (DXGI Output Duplication + SendInput), and the internal synthetic test source.

pub mod synthetic;

#[cfg(target_os = "macos")]
pub mod macos;

#[cfg(target_os = "windows")]
pub mod windows;

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub mod stub;

use crate::encoder::VideoEncoder;
use rd_protocol::{
    CursorShape, DisplayInfo, PermissionKind, PermissionsState, RemoteDesktopInputEvent,
};
use std::sync::Arc;
use tokio::sync::mpsc;

/// Raw captured desktop frame in 32-bit BGRA pixel layout.
#[derive(Debug, Clone)]
pub struct RawBgraFrame {
    pub data: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub stride: usize,
    pub timestamp_us: u64,
    pub cursor_included: bool,
}

/// Asynchronous events emitted by an active display capture stream.
#[derive(Debug)]
pub enum CaptureEvent {
    Frame(RawBgraFrame),
    PermissionLost(String),
}

/// Handle to a running display capture stream. Dropping it stops capture and frees OS resources.
pub trait CaptureStream: Send {
    fn reconfigure(
        &mut self,
        display_id: u32,
        width: u32,
        height: u32,
        fps: u32,
    ) -> Result<(), String>;
}

/// Outcome of injecting a remote input event into the host OS.
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub enum InputResult {
    /// Event injected successfully, with optional updated normalized cursor state (e.g. `mouseMoveRel`).
    Ok(Option<(f64, f64, bool, CursorShape)>),
    /// Event blocked by Windows UIPI against an elevated foreground process.
    UipiBlocked(String),
    /// Event skipped because OS accessibility permission is missing.
    PermissionDenied(String),
}

/// Cross-platform native remote desktop backend trait.
pub trait PlatformBackend: Send + Sync {
    fn platform_name(&self) -> &'static str;
    fn hardware_encoder_available(&self) -> bool;
    fn probe_permissions(&self) -> PermissionsState;
    fn request_permission(&self, permission: PermissionKind) -> (bool, PermissionsState);
    fn list_displays(&self) -> Vec<DisplayInfo>;

    fn start_capture(
        &self,
        display_id: u32,
        width: u32,
        height: u32,
        fps: u32,
    ) -> Result<(Box<dyn CaptureStream>, mpsc::Receiver<CaptureEvent>), String>;

    /// Creates a platform-native hardware H.264 encoder when available, or returns `None` to fall
    /// back to software OpenH264.
    fn create_h264_encoder(
        &self,
        _width: u32,
        _height: u32,
        _fps: u32,
        _bitrate_bps: u32,
    ) -> Option<Box<dyn VideoEncoder>> {
        None
    }

    /// Optional platform-accelerated JPEG encoder; returns `None` to use pure-Rust `jpeg-encoder`.
    fn encode_jpeg_fast(
        &self,
        _bgra: &[u8],
        _width: u32,
        _height: u32,
        _stride: usize,
        _quality: u8,
    ) -> Option<Vec<u8>> {
        None
    }

    fn cursor_state(&self, display_id: u32) -> Option<(f64, f64, bool, CursorShape)>;

    fn inject_input(
        &self,
        display_id: u32,
        event: &RemoteDesktopInputEvent,
        map_primary_modifier: bool,
    ) -> InputResult;
}

/// Instantiates the active backend: synthetic test source only when explicitly opted in via the
/// internal test flag, otherwise the native OS backend.
pub fn create_backend(use_synthetic_test_source: bool) -> Arc<dyn PlatformBackend> {
    if use_synthetic_test_source {
        return Arc::new(synthetic::SyntheticTestBackend::new());
    }
    #[cfg(target_os = "macos")]
    {
        Arc::new(macos::MacOsBackend::new())
    }
    #[cfg(target_os = "windows")]
    {
        Arc::new(windows::WindowsBackend::new())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Arc::new(stub::StubBackend::new())
    }
}
