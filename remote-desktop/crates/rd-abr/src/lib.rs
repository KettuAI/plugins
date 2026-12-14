//! Adaptive bitrate controller, 4-tier quality presets, static-screen dirty detection,
//! and queueing-delay / byte-level BWE pacing state machine.

pub mod controller;
pub mod dirty;
pub mod preset;

pub use controller::{
    AbrController, AbrStats, AckSample, FrameDecision, IdrReason, MAX_IN_FLIGHT_FRAMES,
    MIN_IN_FLIGHT_BUDGET_BYTES, QUEUE_DELAY_CONGESTION_MS, TARGET_QUEUE_MS,
};
pub use dirty::{FrameDelta, FrameDirtyDetector};
pub use preset::{
    compute_target_dimensions, compute_target_dimensions_capped, compute_target_dimensions_for,
    compute_target_dimensions_for_profile, preset_profile, preset_profile_for, QualityProfile,
};
