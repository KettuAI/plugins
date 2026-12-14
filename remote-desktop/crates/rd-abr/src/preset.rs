//! Quality preset target dimensions, frame rates, bitrates, and JPEG compression levels.

use rd_protocol::{QualityPreset, TransportHint};

/// Target encoding parameters for a quality tier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QualityProfile {
    pub preset: QualityPreset,
    /// Maximum vertical output height in pixels (`0` means native display pixel height).
    pub max_height: u32,
    /// Target frames per second.
    pub target_fps: u32,
    /// Minimum adaptive FPS under congestion.
    pub min_fps: u32,
    /// Minimum target bitrate in bits per second.
    pub min_bitrate_bps: u32,
    /// Initial / nominal target bitrate in bits per second.
    pub initial_bitrate_bps: u32,
    /// Maximum target bitrate in bits per second.
    pub max_bitrate_bps: u32,
    /// Baseline JPEG quality (1..=100) for fallback mode.
    pub jpeg_quality: u8,
}

/// Returns the target profile for `preset`, adapting `QualityPreset::Auto` to `transport`:
/// - `Direct` (LAN / local): unlocks native pixel height (capped at 3840x2160) at 60 fps and
///   10–20 Mbps so Retina/4K LAN streams start crisp while still protected by real-time ABR.
/// - `P2p` / `Relay` / `None` (WAN / unknown): targets up to 1440p at 60 fps and 5–12 Mbps.
pub fn preset_profile_for(preset: QualityPreset, transport: Option<TransportHint>) -> QualityProfile {
    match (preset, transport) {
        (QualityPreset::Auto, Some(TransportHint::Direct)) => QualityProfile {
            preset,
            max_height: 0, // Native pixel height (capped at 3840x2160 for H.264 Level 5.1 safety)
            target_fps: 60,
            min_fps: 20,
            min_bitrate_bps: 1_500_000,
            initial_bitrate_bps: 10_000_000,
            max_bitrate_bps: 20_000_000,
            jpeg_quality: 88,
        },
        (QualityPreset::Auto, Some(TransportHint::P2p | TransportHint::Relay) | None) => {
            QualityProfile {
                preset,
                max_height: 1440,
                target_fps: 60,
                min_fps: 15,
                min_bitrate_bps: 1_000_000,
                initial_bitrate_bps: 5_000_000,
                max_bitrate_bps: 12_000_000,
                jpeg_quality: 80,
            }
        }
        (QualityPreset::Smooth, _) => QualityProfile {
            preset,
            max_height: 720,
            target_fps: 30,
            min_fps: 12,
            min_bitrate_bps: 450_000,
            initial_bitrate_bps: 1_500_000,
            max_bitrate_bps: 2_500_000,
            jpeg_quality: 60,
        },
        (QualityPreset::Crisp, _) => QualityProfile {
            preset,
            max_height: 1440,
            target_fps: 60,
            min_fps: 15,
            min_bitrate_bps: 2_000_000,
            initial_bitrate_bps: 8_000_000,
            max_bitrate_bps: 14_000_000,
            jpeg_quality: 86,
        },
        (QualityPreset::Native, _) => QualityProfile {
            preset,
            max_height: 0, // Native pixel height (capped at 3840x2160 for H.264 Level 5.1 safety)
            target_fps: 60,
            min_fps: 20,
            min_bitrate_bps: 4_000_000,
            initial_bitrate_bps: 12_000_000,
            max_bitrate_bps: 24_000_000,
            jpeg_quality: 92,
        },
    }
}

/// Returns the default (transport-agnostic) target profile for each of the 4 quality presets.
pub fn preset_profile(preset: QualityPreset) -> QualityProfile {
    preset_profile_for(preset, None)
}

/// Computes aspect-preserving, even-aligned H.264 dimensions for `src_w x src_h` under `preset`.
/// Never upscales above source resolution and guarantees even dimensions `>= 16`.
pub fn compute_target_dimensions(src_w: u32, src_h: u32, preset: QualityPreset) -> (u32, u32) {
    compute_target_dimensions_capped(src_w, src_h, preset, None)
}

/// Computes aspect-preserving, even-aligned H.264 dimensions for `src_w x src_h` under `preset`
/// using the default (transport-agnostic) profile, optionally applying an additional vertical cap.
pub fn compute_target_dimensions_capped(
    src_w: u32,
    src_h: u32,
    preset: QualityPreset,
    max_height_override: Option<u32>,
) -> (u32, u32) {
    compute_target_dimensions_for(src_w, src_h, preset, None, max_height_override)
}

/// Computes aspect-preserving, even-aligned H.264 dimensions for `src_w x src_h` under `preset`
/// and optional `transport` hint, optionally applying an additional vertical height cap (e.g.,
/// when slow viewer decoding steps down resolution without collapsing encoder bitrate).
pub fn compute_target_dimensions_for(
    src_w: u32,
    src_h: u32,
    preset: QualityPreset,
    transport: Option<TransportHint>,
    max_height_override: Option<u32>,
) -> (u32, u32) {
    compute_target_dimensions_for_profile(
        src_w,
        src_h,
        preset_profile_for(preset, transport),
        max_height_override,
    )
}

/// Computes aspect-preserving, even-aligned H.264 dimensions for `src_w x src_h` using an
/// already-resolved `QualityProfile` and optional vertical height override.
pub fn compute_target_dimensions_for_profile(
    src_w: u32,
    src_h: u32,
    profile: QualityProfile,
    max_height_override: Option<u32>,
) -> (u32, u32) {
    let w = src_w.max(16);
    let h = src_h.max(16);

    // Cap native-height profiles (Native, LAN Auto) at 3840x2160 to stay safely within
    // ubiquitous H.264 Level 5.1 hardware decoders.
    let preset_max_h = if profile.max_height == 0 {
        2160
    } else {
        profile.max_height
    };
    let max_h = match max_height_override {
        Some(cap) if cap >= 16 => preset_max_h.min(cap),
        _ => preset_max_h,
    };
    let max_w = if profile.max_height == 0 { 3840 } else { u32::MAX };

    let mut scale = 1.0_f64;
    if h > max_h {
        scale = scale.min(max_h as f64 / h as f64);
    }
    if w > max_w {
        scale = scale.min(max_w as f64 / w as f64);
    }

    let scaled_w = ((w as f64) * scale).round() as u32;
    let scaled_h = ((h as f64) * scale).round() as u32;

    let even_w = (scaled_w & !1).max(16);
    let even_h = (scaled_h & !1).max(16);
    (even_w, even_h)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_even_aspect_preserving_dimensions() {
        assert_eq!(
            compute_target_dimensions(2560, 1440, QualityPreset::Smooth),
            (1280, 720)
        );
        assert_eq!(
            compute_target_dimensions(2560, 1440, QualityPreset::Auto),
            (2560, 1440)
        );
        assert_eq!(
            compute_target_dimensions(3840, 2160, QualityPreset::Auto),
            (2560, 1440)
        );
        assert_eq!(
            compute_target_dimensions(2560, 1440, QualityPreset::Crisp),
            (2560, 1440)
        );
        assert_eq!(
            compute_target_dimensions(1280, 720, QualityPreset::Crisp),
            (1280, 720) // never upscales
        );
        // Odd source dimensions are rounded to even H.264 multiples.
        let (w, h) = compute_target_dimensions(1511, 983, QualityPreset::Native);
        assert_eq!(w % 2, 0);
        assert_eq!(h % 2, 0);
    }

    #[test]
    fn lan_direct_auto_unlocks_native_2160p_while_wan_auto_caps_at_1440p() {
        // LAN Direct Auto preserves native 4K and Retina dimensions up to 3840x2160.
        assert_eq!(
            compute_target_dimensions_for(
                3840,
                2160,
                QualityPreset::Auto,
                Some(TransportHint::Direct),
                None,
            ),
            (3840, 2160)
        );
        assert_eq!(
            compute_target_dimensions_for(
                3024,
                1964,
                QualityPreset::Auto,
                Some(TransportHint::Direct),
                None,
            ),
            (3024, 1964)
        );
        // 5K Retina still capped safely at 3840x2160 for H.264 Level 5.1.
        assert_eq!(
            compute_target_dimensions_for(
                5120,
                2880,
                QualityPreset::Auto,
                Some(TransportHint::Direct),
                None,
            ),
            (3840, 2160)
        );
        // Slow-decode override still caps LAN Auto smoothly.
        assert_eq!(
            compute_target_dimensions_for(
                3840,
                2160,
                QualityPreset::Auto,
                Some(TransportHint::Direct),
                Some(1440),
            ),
            (2560, 1440)
        );

        // WAN (P2P / Relay / omitted) Auto caps at 1440p.
        for transport in [Some(TransportHint::P2p), Some(TransportHint::Relay), None] {
            assert_eq!(
                compute_target_dimensions_for(3840, 2160, QualityPreset::Auto, transport, None),
                (2560, 1440)
            );
            assert_eq!(
                compute_target_dimensions_for(2560, 1440, QualityPreset::Auto, transport, None),
                (2560, 1440)
            );
        }
    }

    #[test]
    fn preset_profiles_match_lan_and_wan_targets() {
        let lan_auto = preset_profile_for(QualityPreset::Auto, Some(TransportHint::Direct));
        assert_eq!(lan_auto.max_height, 0);
        assert_eq!(lan_auto.target_fps, 60);
        assert_eq!(lan_auto.min_fps, 20);
        assert_eq!(lan_auto.min_bitrate_bps, 1_500_000);
        assert_eq!(lan_auto.initial_bitrate_bps, 10_000_000);
        assert_eq!(lan_auto.max_bitrate_bps, 20_000_000);
        assert_eq!(lan_auto.jpeg_quality, 88);

        for transport in [Some(TransportHint::P2p), Some(TransportHint::Relay), None] {
            let wan_auto = preset_profile_for(QualityPreset::Auto, transport);
            assert_eq!(wan_auto.max_height, 1440);
            assert_eq!(wan_auto.target_fps, 60);
            assert_eq!(wan_auto.min_fps, 15);
            assert_eq!(wan_auto.min_bitrate_bps, 1_000_000);
            assert_eq!(wan_auto.initial_bitrate_bps, 5_000_000);
            assert_eq!(wan_auto.max_bitrate_bps, 12_000_000);
            assert_eq!(wan_auto.jpeg_quality, 80);
        }
        assert_eq!(
            preset_profile(QualityPreset::Auto),
            preset_profile_for(QualityPreset::Auto, None)
        );

        let crisp = preset_profile_for(QualityPreset::Crisp, Some(TransportHint::Direct));
        assert_eq!(crisp.max_height, 1440);
        assert_eq!(crisp.target_fps, 60);
        assert_eq!(crisp.min_fps, 15);
        assert_eq!(crisp.min_bitrate_bps, 2_000_000);
        assert_eq!(crisp.initial_bitrate_bps, 8_000_000);
        assert_eq!(crisp.max_bitrate_bps, 14_000_000);
        assert_eq!(crisp.jpeg_quality, 86);

        let smooth = preset_profile_for(QualityPreset::Smooth, Some(TransportHint::Direct));
        assert_eq!(smooth.max_height, 720);
        assert_eq!(smooth.target_fps, 30);
        assert_eq!(smooth.min_fps, 12);
        assert_eq!(smooth.min_bitrate_bps, 450_000);
        assert_eq!(smooth.initial_bitrate_bps, 1_500_000);
        assert_eq!(smooth.max_bitrate_bps, 2_500_000);
        assert_eq!(smooth.jpeg_quality, 60);

        let native = preset_profile_for(QualityPreset::Native, Some(TransportHint::Relay));
        assert_eq!(native.max_height, 0);
        assert_eq!(native.target_fps, 60);
        assert_eq!(native.min_fps, 20);
        assert_eq!(native.min_bitrate_bps, 4_000_000);
        assert_eq!(native.initial_bitrate_bps, 12_000_000);
        assert_eq!(native.max_bitrate_bps, 24_000_000);
        assert_eq!(native.jpeg_quality, 92);
    }
}
