//! Platform backend abstraction unifying macOS (ScreenCaptureKit + async VideoToolbox + CGEvent),
//! Windows (DXGI Output Duplication + Media Foundation hardware H.264 + SendInput), and the
//! internal synthetic test source.

pub mod synthetic;

#[cfg(target_os = "macos")]
pub mod macos;

#[cfg(target_os = "windows")]
pub mod windows;

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub mod stub;

use crate::encoder::{AsyncEncodedOutput, VideoEncoder};
use rd_protocol::{
    CursorShape, DisplayInfo, PermissionKind, PermissionsState, RemoteDesktopInputEvent,
};
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::mpsc;

/// Pixel backing storage for a captured frame.
#[derive(Debug)]
pub enum FrameBacking {
    /// CPU-accessible 32-bit BGRA pixel buffer.
    Bgra { data: Vec<u8>, stride: usize },
    /// Retained macOS `CVPixelBuffer` passed zero-copy from ScreenCaptureKit into VideoToolbox.
    #[cfg(target_os = "macos")]
    MacPixelBuffer(macos::RetainedPixelBuffer),
}

/// Captured desktop frame shared via `Arc` across capture, latest-frame cache, and encoder threads
/// with zero redundant full-frame copies.
#[derive(Debug)]
pub struct CapturedFrame {
    pub backing: FrameBacking,
    pub width: u32,
    pub height: u32,
    pub timestamp_us: u64,
    pub cursor_included: bool,
    /// Platform-supplied dirty hint (`Some(true)` if OS reported dirty rects / accumulated frames,
    /// `Some(false)` if OS reported no pixel changes, `None` when CPU fingerprint check is needed).
    pub dirty_hint: Option<bool>,
    /// Capture timestamp used for per-frame end-to-end pipeline timing metrics.
    pub captured_at: Instant,
}

impl CapturedFrame {
    pub fn from_bgra(
        data: Vec<u8>,
        width: u32,
        height: u32,
        stride: usize,
        timestamp_us: u64,
        cursor_included: bool,
        dirty_hint: Option<bool>,
    ) -> Arc<Self> {
        Arc::new(Self {
            backing: FrameBacking::Bgra { data, stride },
            width,
            height,
            timestamp_us,
            cursor_included,
            dirty_hint,
            captured_at: Instant::now(),
        })
    }

    /// Borrows read-only BGRA pixels and stride for software/JPEG encoding or fallback hashing.
    pub fn with_bgra<R>(&self, f: impl FnOnce(&[u8], usize) -> R) -> Option<R> {
        match &self.backing {
            FrameBacking::Bgra { data, stride } => Some(f(data, *stride)),
            #[cfg(target_os = "macos")]
            FrameBacking::MacPixelBuffer(pb) => pb.with_locked_bgra(f),
        }
    }
}

/// Asynchronous events emitted by an active display capture stream.
#[derive(Debug)]
pub enum CaptureEvent {
    Frame(Arc<CapturedFrame>),
    CursorState {
        x: f64,
        y: f64,
        visible: bool,
        shape: CursorShape,
    },
    /// A temporary first-frame delay. Keep the capture stream alive while Windows retries.
    #[allow(dead_code)] // Windows only.
    ScreenSaverActive,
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
        local_cursor: bool,
    ) -> Result<(), String>;
}

/// Outcome of injecting a remote input event into the host OS.
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub enum InputResult {
    /// Event injected successfully, with optional updated normalized cursor state.
    Ok(Option<(f64, f64, bool, CursorShape)>),
    /// Event blocked by Windows UIPI against an elevated foreground process.
    UipiBlocked(String),
    /// Event skipped because OS accessibility permission is missing.
    PermissionDenied(String),
}

#[derive(Debug, PartialEq, Eq)]
pub enum ScreenSaverExit {
    /// A close request was sent, or the system does not permit it.
    Finished,
    /// No request was sent. The saver window may still be starting up.
    Retry,
    /// The viewer lost control or paused before posting. Preserve the retry budget.
    Deferred,
}

/// Cross-platform native remote desktop backend trait.
pub trait PlatformBackend: Send + Sync {
    fn platform_name(&self) -> &'static str;
    fn hardware_encoder_available(&self) -> bool;
    fn probe_permissions(&self) -> PermissionsState;
    fn request_permission(&self, permission: PermissionKind) -> (bool, PermissionsState);
    fn list_displays(&self) -> Vec<DisplayInfo>;

    /// Recheck the live control grant after any blocking OS queries and before acting.
    /// Only a transient failure before posting a close request is retryable.
    fn request_screen_saver_exit(&self, _still_allowed: &dyn Fn() -> bool) -> ScreenSaverExit {
        ScreenSaverExit::Finished
    }

    fn start_capture(
        &self,
        display_id: u32,
        width: u32,
        height: u32,
        fps: u32,
        local_cursor: bool,
    ) -> Result<(Box<dyn CaptureStream>, mpsc::Receiver<CaptureEvent>), String>;

    /// Creates a platform-native hardware H.264 encoder when available, or returns `None` to fall
    /// back to software OpenH264. When `async_output_tx` is provided, asynchronous hardware
    /// encoders (e.g., macOS VideoToolbox) deliver encoded frames directly into the sink without
    /// blocking the submit thread.
    fn create_h264_encoder(
        &self,
        _width: u32,
        _height: u32,
        _fps: u32,
        _bitrate_bps: u32,
        _async_output_tx: Option<mpsc::UnboundedSender<AsyncEncodedOutput>>,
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

    #[allow(dead_code)]
    fn cursor_state(&self, display_id: u32) -> Option<(f64, f64, bool, CursorShape)>;

    fn inject_input(
        &self,
        display_id: u32,
        event: &RemoteDesktopInputEvent,
        map_primary_modifier: bool,
    ) -> InputResult;

    /// Releases any synthetic keys, modifiers, or mouse buttons currently held by remote input.
    /// Invoked on disconnect, mode change to read-only, viewer pause/blur, modifier-map change,
    /// explicit `input.releaseAll`, and process shutdown.
    fn release_all_inputs(&self) {}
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
