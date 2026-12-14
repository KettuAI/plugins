//! Quality preset target dimensions, frame rates, bitrates, and JPEG compression levels.

use rd_protocol::QualityPreset;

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

/// Returns the static target profile for each of the 4 quality presets.
pub fn preset_profile(preset: QualityPreset) -> QualityProfile {
    match preset {
        QualityPreset::Smooth => QualityProfile {
            preset,
            max_height: 720,
            target_fps: 30,
            min_fps: 12,
            min_bitrate_bps: 450_000,
            initial_bitrate_bps: 1_500_000,
            max_bitrate_bps: 2_500_000,
            jpeg_quality: 60,
        },
        QualityPreset::Auto => QualityProfile {
            preset,
            max_height: 1080,
            target_fps: 30,
            min_fps: 15,
            min_bitrate_bps: 800_000,
            initial_bitrate_bps: 3_500_000,
            max_bitrate_bps: 6_500_000,
            jpeg_quality: 75,
        },
        QualityPreset::Crisp => QualityProfile {
            preset,
            max_height: 1440,
            target_fps: 30,
            min_fps: 15,
            min_bitrate_bps: 2_000_000,
            initial_bitrate_bps: 6_000_000,
            max_bitrate_bps: 10_000_000,
            jpeg_quality: 84,
        },
        QualityPreset::Native => QualityProfile {
            preset,
            max_height: 0, // Native pixel height (capped at 2160p for H.264 level 5.1 safety)
            target_fps: 60,
            min_fps: 20,
            min_bitrate_bps: 4_000_000,
            initial_bitrate_bps: 12_000_000,
            max_bitrate_bps: 20_000_000,
            jpeg_quality: 90,
        },
    }
}

/// Computes aspect-preserving, even-aligned H.264 dimensions for `src_w x src_h` under `preset`.
/// Never upscales above source resolution and guarantees even dimensions `>= 16`.
pub fn compute_target_dimensions(src_w: u32, src_h: u32, preset: QualityPreset) -> (u32, u32) {
    compute_target_dimensions_capped(src_w, src_h, preset, None)
}

/// Computes aspect-preserving, even-aligned H.264 dimensions for `src_w x src_h` under `preset`,
/// optionally applying an additional vertical height cap (e.g., when slow viewer decoding steps
/// down resolution without collapsing encoder bitrate).
pub fn compute_target_dimensions_capped(
    src_w: u32,
    src_h: u32,
    preset: QualityPreset,
    max_height_override: Option<u32>,
) -> (u32, u32) {
    let w = src_w.max(16);
    let h = src_h.max(16);
    let profile = preset_profile(preset);

    // Cap Native at 3840x2160 to stay safely within ubiquitous H.264 Level 5.1 hardware decoders.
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
            (1920, 1080)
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
}
