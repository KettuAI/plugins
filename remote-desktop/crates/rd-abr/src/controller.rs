//! Adaptive bitrate and strict `inFlight <= 2` congestion / IDR recovery controller.

use crate::preset::{preset_profile, QualityProfile};
use rd_protocol::QualityPreset;
use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// Strict maximum number of unacknowledged media frames permitted in flight per viewer.
pub const MAX_IN_FLIGHT_FRAMES: usize = 2;

/// Decision produced by `AbrController::before_capture` for each candidate frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameDecision {
    /// Drop this frame without encoding (e.g., paused, static screen, or `inFlight >= 2`).
    Drop,
    /// Encode and emit the frame.
    Encode {
        /// Force an IDR keyframe (initial frame, unpause, display change, explicit request, or drop recovery).
        force_keyframe: bool,
        /// Re-emit `H264_CONFIG` (`avcC`) before the keyframe (initial frame, unpause, or resolution/display change).
        emit_config: bool,
        /// Current target bitrate in bps.
        bitrate_bps: u32,
        /// Current baseline JPEG quality (1..=100).
        jpeg_quality: u8,
    },
}

/// Diagnostic snapshot of ABR state.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AbrStats {
    pub preset: QualityPreset,
    pub target_bitrate_bps: u32,
    pub target_fps: u32,
    pub in_flight: usize,
    pub dropped_frames: u64,
    pub sent_frames: u64,
    pub ewma_decode_ms: f64,
    pub ewma_rtt_ms: f64,
}

#[derive(Debug, Clone, Copy)]
struct InFlightEntry {
    seq: u32,
    sent_at: Instant,
}

/// Per-viewer adaptive bitrate, frame-pacing, and `inFlight <= 2` drop/recovery state machine.
#[derive(Debug)]
pub struct AbrController {
    profile: QualityProfile,
    paused: bool,
    target_bitrate_bps: u32,
    target_fps: u32,
    jpeg_quality: u8,
    in_flight: VecDeque<InFlightEntry>,
    next_seq: u32,
    last_acked_seq: u32,
    force_keyframe: bool,
    emit_config: bool,
    dropped_since_last_send: bool,
    healthy_acks_streak: u32,
    dropped_frames: u64,
    sent_frames: u64,
    ewma_decode_ms: f64,
    ewma_rtt_ms: f64,
    last_bitrate_step_at: Instant,
}

impl AbrController {
    pub fn new(preset: QualityPreset) -> Self {
        let profile = preset_profile(preset);
        Self {
            profile,
            paused: false,
            target_bitrate_bps: profile.initial_bitrate_bps,
            target_fps: profile.target_fps,
            jpeg_quality: profile.jpeg_quality,
            in_flight: VecDeque::with_capacity(4),
            next_seq: 1,
            last_acked_seq: 0,
            force_keyframe: true,
            emit_config: true,
            dropped_since_last_send: false,
            healthy_acks_streak: 0,
            dropped_frames: 0,
            sent_frames: 0,
            ewma_decode_ms: 0.0,
            ewma_rtt_ms: 0.0,
            last_bitrate_step_at: Instant::now(),
        }
    }

    pub fn preset(&self) -> QualityPreset {
        self.profile.preset
    }

    pub fn target_bitrate_bps(&self) -> u32 {
        self.target_bitrate_bps
    }

    pub fn target_fps(&self) -> u32 {
        self.target_fps
    }

    pub fn frame_interval(&self) -> Duration {
        let fps = self.target_fps.max(1) as u64;
        Duration::from_micros(1_000_000 / fps)
    }

    pub fn in_flight_count(&self) -> usize {
        self.in_flight.len()
    }

    pub fn is_paused(&self) -> bool {
        self.paused
    }

    /// Allocates the next monotonic `rd/video` sequence number (`1, 2, 3, ...`).
    pub fn alloc_seq(&mut self) -> u32 {
        let seq = self.next_seq;
        self.next_seq = self.next_seq.wrapping_add(1).max(1);
        seq
    }

    /// Updates quality preset, resetting target bitrate/FPS and requesting fresh config + IDR.
    pub fn set_quality(&mut self, preset: QualityPreset) {
        self.profile = preset_profile(preset);
        self.target_bitrate_bps = self.profile.initial_bitrate_bps;
        self.target_fps = self.profile.target_fps;
        self.jpeg_quality = self.profile.jpeg_quality;
        self.force_keyframe = true;
        self.emit_config = true;
        self.healthy_acks_streak = 0;
    }

    /// Pauses or resumes video streaming. Resuming clears stale in-flight accounting and forces
    /// immediate `H264_CONFIG` + `H264_KEY` (or fresh `JPEG_FRAME`) delivery.
    pub fn set_paused(&mut self, paused: bool) {
        self.paused = paused;
        if !paused {
            self.in_flight.clear();
            self.force_keyframe = true;
            self.emit_config = true;
            self.dropped_since_last_send = false;
        }
    }

    /// Schedules an immediate keyframe (e.g., on `video.requestKeyframe` or display change).
    pub fn request_keyframe(&mut self, with_config: bool) {
        self.force_keyframe = true;
        if with_config {
            self.emit_config = true;
        }
    }

    /// Evaluates whether a dirty captured frame should be encoded right now or dropped for backpressure.
    pub fn on_dirty_frame(&mut self, now: Instant) -> FrameDecision {
        if self.paused {
            return FrameDecision::Drop;
        }

        // Strict in-flight limit: never allow more than 2 unacknowledged media frames in flight.
        if self.in_flight.len() >= MAX_IN_FLIGHT_FRAMES {
            self.dropped_frames += 1;
            self.dropped_since_last_send = true;
            self.healthy_acks_streak = 0;
            self.step_down_on_congestion(now);
            return FrameDecision::Drop;
        }

        let force_keyframe = self.force_keyframe || self.dropped_since_last_send;
        let emit_config = self.emit_config;
        FrameDecision::Encode {
            force_keyframe,
            emit_config,
            bitrate_bps: self.target_bitrate_bps,
            jpeg_quality: self.jpeg_quality,
        }
    }

    /// Records that a media frame (`H264_KEY`, `H264_DELTA`, or `JPEG_FRAME`) was sent with `seq`.
    /// Note: `H264_CONFIG` frames are NOT passed here because config frames never consume in-flight slots.
    pub fn on_media_frame_sent(&mut self, seq: u32, was_keyframe: bool, emitted_config: bool, now: Instant) {
        self.in_flight.push_back(InFlightEntry { seq, sent_at: now });
        self.sent_frames += 1;
        if was_keyframe {
            self.force_keyframe = false;
            self.dropped_since_last_send = false;
        }
        if emitted_config {
            self.emit_config = false;
        }
    }

    /// Processes a `video.ack { seq, decodeMs }` message from the client.
    pub fn on_ack(&mut self, seq: u32, decode_ms: Option<f64>, now: Instant) {
        if seq <= self.last_acked_seq {
            return;
        }
        self.last_acked_seq = seq;

        let mut matched_rtt_ms = None;
        while let Some(front) = self.in_flight.front() {
            if front.seq <= seq {
                let entry = self.in_flight.pop_front().unwrap();
                if entry.seq == seq {
                    matched_rtt_ms = Some(now.saturating_duration_since(entry.sent_at).as_secs_f64() * 1000.0);
                }
            } else {
                break;
            }
        }

        if let Some(rtt) = matched_rtt_ms {
            self.ewma_rtt_ms = if self.ewma_rtt_ms == 0.0 {
                rtt
            } else {
                0.8 * self.ewma_rtt_ms + 0.2 * rtt
            };
        }

        if let Some(dms) = decode_ms.filter(|v| v.is_finite() && *v >= 0.0) {
            self.ewma_decode_ms = if self.ewma_decode_ms == 0.0 {
                dms
            } else {
                0.8 * self.ewma_decode_ms + 0.2 * dms
            };
        }

        // Adapt bitrate / FPS based on decode pressure or sustained healthy ACKs.
        let decode_overloaded = self.ewma_decode_ms > 28.0;
        let rtt_overloaded = self.ewma_rtt_ms > 180.0;
        if decode_overloaded || rtt_overloaded {
            self.healthy_acks_streak = 0;
            self.step_down_on_congestion(now);
        } else {
            self.healthy_acks_streak = self.healthy_acks_streak.saturating_add(1);
            if self.healthy_acks_streak >= 15
                && now.saturating_duration_since(self.last_bitrate_step_at) >= Duration::from_secs(1)
            {
                self.step_up_on_recovery(now);
            }
        }
    }

    fn step_down_on_congestion(&mut self, now: Instant) {
        if now.saturating_duration_since(self.last_bitrate_step_at) < Duration::from_millis(500) {
            return;
        }
        self.last_bitrate_step_at = now;
        let reduced = ((self.target_bitrate_bps as f64) * 0.80).round() as u32;
        self.target_bitrate_bps = reduced.max(self.profile.min_bitrate_bps);
        if self.target_bitrate_bps <= self.profile.min_bitrate_bps + 200_000 {
            self.target_fps = self.target_fps.saturating_sub(5).max(self.profile.min_fps);
        }
        if self.jpeg_quality > 45 {
            self.jpeg_quality = self.jpeg_quality.saturating_sub(5).max(45);
        }
    }

    fn step_up_on_recovery(&mut self, now: Instant) {
        self.last_bitrate_step_at = now;
        let step = ((self.profile.max_bitrate_bps - self.profile.min_bitrate_bps) / 10).max(150_000);
        self.target_bitrate_bps = self
            .target_bitrate_bps
            .saturating_add(step)
            .min(self.profile.max_bitrate_bps);
        if self.target_fps < self.profile.target_fps {
            self.target_fps = (self.target_fps + 5).min(self.profile.target_fps);
        }
        if self.jpeg_quality < self.profile.jpeg_quality {
            self.jpeg_quality = (self.jpeg_quality + 3).min(self.profile.jpeg_quality);
        }
    }

    pub fn stats(&self) -> AbrStats {
        AbrStats {
            preset: self.profile.preset,
            target_bitrate_bps: self.target_bitrate_bps,
            target_fps: self.target_fps,
            in_flight: self.in_flight.len(),
            dropped_frames: self.dropped_frames,
            sent_frames: self.sent_frames,
            ewma_decode_ms: self.ewma_decode_ms,
            ewma_rtt_ms: self.ewma_rtt_ms,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_strict_in_flight_max_2_and_forces_idr_recovery_after_drop() {
        let mut abr = AbrController::new(QualityPreset::Auto);
        let t0 = Instant::now();

        // Frame 1: initial frame requires config + keyframe.
        let d1 = abr.on_dirty_frame(t0);
        assert!(matches!(
            d1,
            FrameDecision::Encode {
                force_keyframe: true,
                emit_config: true,
                ..
            }
        ));
        let _config_seq = abr.alloc_seq(); // seq 1 (config, does not consume in-flight slot)
        let s2 = abr.alloc_seq(); // seq 2 (IDR keyframe)
        abr.on_media_frame_sent(s2, true, true, t0);
        assert_eq!(abr.in_flight_count(), 1);

        // Frame 2: delta frame allowed (in_flight == 1 < 2).
        let d2 = abr.on_dirty_frame(t0 + Duration::from_millis(33));
        assert!(matches!(
            d2,
            FrameDecision::Encode {
                force_keyframe: false,
                emit_config: false,
                ..
            }
        ));
        let s3 = abr.alloc_seq();
        abr.on_media_frame_sent(s3, false, false, t0 + Duration::from_millis(33));
        assert_eq!(abr.in_flight_count(), 2);

        // Frame 3: MUST DROP because in_flight == 2!
        let d3 = abr.on_dirty_frame(t0 + Duration::from_millis(66));
        assert_eq!(d3, FrameDecision::Drop);
        assert_eq!(abr.stats().dropped_frames, 1);

        // ACK seq 2 arrives -> in_flight drops to 1, next dirty frame MUST force IDR recovery!
        abr.on_ack(s2, Some(4.5), t0 + Duration::from_millis(80));
        assert_eq!(abr.in_flight_count(), 1);

        let d4 = abr.on_dirty_frame(t0 + Duration::from_millis(100));
        assert!(matches!(
            d4,
            FrameDecision::Encode {
                force_keyframe: true,
                emit_config: false,
                ..
            }
        ));
        let s4 = abr.alloc_seq();
        abr.on_media_frame_sent(s4, true, false, t0 + Duration::from_millis(100));
        assert_eq!(abr.in_flight_count(), 2);

        // ACK seq 4 clears both s3 and s4 -> in_flight == 0, next frame is normal delta!
        abr.on_ack(s4, Some(3.2), t0 + Duration::from_millis(120));
        assert_eq!(abr.in_flight_count(), 0);
        let d5 = abr.on_dirty_frame(t0 + Duration::from_millis(150));
        assert!(matches!(
            d5,
            FrameDecision::Encode {
                force_keyframe: false,
                emit_config: false,
                ..
            }
        ));
    }

    #[test]
    fn unpause_forces_fresh_config_and_keyframe() {
        let mut abr = AbrController::new(QualityPreset::Crisp);
        let t0 = Instant::now();
        let seq = abr.alloc_seq();
        abr.on_media_frame_sent(seq, true, true, t0);

        abr.set_paused(true);
        assert_eq!(abr.on_dirty_frame(t0 + Duration::from_millis(30)), FrameDecision::Drop);

        abr.set_paused(false);
        assert!(matches!(
            abr.on_dirty_frame(t0 + Duration::from_millis(60)),
            FrameDecision::Encode {
                force_keyframe: true,
                emit_config: true,
                ..
            }
        ));
    }

    #[test]
    fn steps_down_bitrate_under_sustained_congestion_and_recovers() {
        let mut abr = AbrController::new(QualityPreset::Auto);
        let initial = abr.target_bitrate_bps();
        let t0 = Instant::now();

        let s1 = abr.alloc_seq();
        abr.on_media_frame_sent(s1, true, true, t0);
        let s2 = abr.alloc_seq();
        abr.on_media_frame_sent(s2, false, false, t0 + Duration::from_millis(30));

        // Drop after 600ms to cross congestion cooldown.
        assert_eq!(abr.on_dirty_frame(t0 + Duration::from_millis(600)), FrameDecision::Drop);
        let lowered = abr.target_bitrate_bps();
        assert!(lowered < initial, "expected bitrate step down: {lowered} < {initial}");

        // Send healthy ACKs spread over > 2s so EWMA RTT decays below congestion threshold and recovers.
        let mut t = t0 + Duration::from_millis(700);
        abr.on_ack(s2, Some(4.0), t);
        for _ in 0..35 {
            t += Duration::from_millis(80);
            let s = abr.alloc_seq();
            abr.on_media_frame_sent(s, false, false, t);
            abr.on_ack(s, Some(4.0), t + Duration::from_millis(12));
        }
        assert!(abr.target_bitrate_bps() > lowered);
    }
}
