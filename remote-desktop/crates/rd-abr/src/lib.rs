//! Adaptive bitrate controller, 4-tier quality presets, static-screen dirty detection,
//! and strict `inFlight <= 2` frame-drop + IDR recovery state machine.

pub mod controller;
pub mod dirty;
pub mod preset;

pub use controller::{AbrController, AbrStats, FrameDecision, MAX_IN_FLIGHT_FRAMES};
pub use dirty::{FrameDelta, FrameDirtyDetector};
pub use preset::{compute_target_dimensions, preset_profile, QualityProfile};
