//! Cross-platform video encoding abstractions:
//! - `VideoEncoder` trait implemented by platform hardware encoders (VideoToolbox) and software OpenH264
//! - Fast BGRA -> bilinear resize -> I420 (YUV 4:2:0) converter
//! - OpenH264 software H.264 encoder emitting ISO/IEC 14496-15 `avcC` + 4-byte BE AVCC samples
//! - Pure-Rust baseline JPEG encoder fallback

use openh264::encoder::{Encoder, EncoderConfig, RateControlMode, UsageType};
use openh264::formats::YUVBuffer;
use rd_protocol::{annex_b_to_avcc_sample, build_avcc_config_multi};

/// Output of encoding a single captured BGRA frame.
#[derive(Debug, Clone)]
pub struct EncodedFrame {
    /// Updated `AVCDecoderConfigurationRecord` (`avcC`) when SPS/PPS are present or refreshed.
    pub avcc_config: Option<Vec<u8>>,
    /// 4-byte Big-Endian length-prefixed AVCC access unit payload.
    pub payload: Vec<u8>,
    /// True if this access unit is an IDR keyframe.
    pub is_keyframe: bool,
    /// True if compressed by a hardware encoder.
    pub hardware_encoded: bool,
}

/// Unified video encoder interface for H.264 hardware and software implementations.
pub trait VideoEncoder: Send {
    fn is_hardware(&self) -> bool;
    fn dimensions(&self) -> (u32, u32);
    fn update_bitrate(&mut self, bitrate_bps: u32);
    fn encode_bgra(
        &mut self,
        bgra: &[u8],
        width: u32,
        height: u32,
        stride: usize,
        timestamp_us: u64,
        force_keyframe: bool,
    ) -> Result<Option<EncodedFrame>, String>;
}

/// Cross-platform software H.264 encoder backed by Cisco OpenH264 (BSD-2-Clause).
pub struct OpenH264Encoder {
    encoder: Encoder,
    width: u32,
    height: u32,
    fps: u32,
    bitrate_bps: u32,
    yuv_buf: Vec<u8>,
    last_avcc: Option<Vec<u8>>,
    encoded_any: bool,
}

impl OpenH264Encoder {
    pub fn new(width: u32, height: u32, fps: u32, bitrate_bps: u32) -> Result<Self, String> {
        let even_w = (width & !1).max(16);
        let even_h = (height & !1).max(16);
        let encoder = build_openh264_instance(fps, bitrate_bps)?;
        let yuv_len = ((even_w as usize) * (even_h as usize) * 3) / 2;
        Ok(Self {
            encoder,
            width: even_w,
            height: even_h,
            fps: fps.max(1),
            bitrate_bps: bitrate_bps.max(200_000),
            yuv_buf: vec![0u8; yuv_len],
            last_avcc: None,
            encoded_any: false,
        })
    }
}

fn build_openh264_instance(fps: u32, bitrate_bps: u32) -> Result<Encoder, String> {
    let clamped_bps = bitrate_bps.max(200_000);
    let clamped_fps = fps.clamp(1, 60) as f32;
    let cfg = EncoderConfig::new()
        .debug(false)
        .usage_type(UsageType::CameraVideoRealTime)
        .rate_control_mode(RateControlMode::Bitrate)
        .set_bitrate_bps(clamped_bps)
        .max_frame_rate(clamped_fps)
        .enable_skip_frame(true);
    Encoder::with_api_config(openh264::OpenH264API::from_source(), cfg)
        .map_err(|e| format!("failed to initialize OpenH264 encoder: {e}"))
}

impl VideoEncoder for OpenH264Encoder {
    fn is_hardware(&self) -> bool {
        false
    }

    fn dimensions(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn update_bitrate(&mut self, bitrate_bps: u32) {
        let clamped = bitrate_bps.max(200_000);
        // Recreate only when target bitrate shifts by >= 20% to avoid gratuitous IDR flashes.
        let diff = self.bitrate_bps.abs_diff(clamped);
        if diff.saturating_mul(5) >= self.bitrate_bps {
            if let Ok(fresh) = build_openh264_instance(self.fps, clamped) {
                self.encoder = fresh;
                self.bitrate_bps = clamped;
                self.encoded_any = false;
            }
        }
    }

    fn encode_bgra(
        &mut self,
        bgra: &[u8],
        width: u32,
        height: u32,
        stride: usize,
        _timestamp_us: u64,
        force_keyframe: bool,
    ) -> Result<Option<EncodedFrame>, String> {
        if width != self.width || height != self.height {
            return Err(format!(
                "OpenH264 dimension mismatch: expected {}x{}, got {}x{}",
                self.width, self.height, width, height
            ));
        }
        // Frame 1 is always an IDR after initialization; only call force_intra_frame once initialized.
        if force_keyframe && self.encoded_any {
            self.encoder.force_intra_frame();
        }
        bgra_to_i420(bgra, width as usize, height as usize, stride, &mut self.yuv_buf);
        let yuv = YUVBuffer::from_vec(
            self.yuv_buf.clone(),
            self.width as usize,
            self.height as usize,
        );
        let bitstream = self
            .encoder
            .encode(&yuv)
            .map_err(|e| format!("OpenH264 encode failed: {e}"))?;
        self.encoded_any = true;

        let annex_b = bitstream.to_vec();
        if annex_b.is_empty() {
            return Ok(None);
        }

        let conv = annex_b_to_avcc_sample(&annex_b);
        if conv.avcc_sample.is_empty() {
            return Ok(None);
        }

        let avcc_config = if !conv.sps_list.is_empty() && !conv.pps_list.is_empty() {
            let cfg = build_avcc_config_multi(&conv.sps_list, &conv.pps_list)
                .map_err(|e| format!("failed to build avcC from OpenH264 SPS/PPS: {e}"))?;
            self.last_avcc = Some(cfg.clone());
            Some(cfg)
        } else if conv.is_keyframe {
            self.last_avcc.clone()
        } else {
            None
        };

        Ok(Some(EncodedFrame {
            avcc_config,
            payload: conv.avcc_sample,
            is_keyframe: conv.is_keyframe,
            hardware_encoded: false,
        }))
    }
}

/// Resizes a BGRA buffer to `(dst_w, dst_h)` using fast bilinear sampling when dimensions differ.
/// Returns a tightly packed BGRA buffer (`stride == dst_w * 4`).
pub fn resize_bgra_if_needed(
    src: &[u8],
    src_w: u32,
    src_h: u32,
    src_stride: usize,
    dst_w: u32,
    dst_h: u32,
) -> (Vec<u8>, usize) {
    let dw = dst_w as usize;
    let dh = dst_h as usize;
    let dst_stride = dw * 4;
    if src_w == dst_w && src_h == dst_h {
        if src_stride == dst_stride && src.len() >= dst_stride * dh {
            return (src[..dst_stride * dh].to_vec(), dst_stride);
        }
        let mut out = vec![0u8; dst_stride * dh];
        for y in 0..dh {
            let s_off = y * src_stride;
            let d_off = y * dst_stride;
            out[d_off..d_off + dst_stride].copy_from_slice(&src[s_off..s_off + dst_stride]);
        }
        return (out, dst_stride);
    }

    let sw = src_w as usize;
    let sh = src_h as usize;
    let mut out = vec![0u8; dst_stride * dh];

    let x_ratio = ((sw as u64) << 16) / (dw as u64).max(1);
    let y_ratio = ((sh as u64) << 16) / (dh as u64).max(1);

    for dy in 0..dh {
        let sy_fp = (dy as u64) * y_ratio;
        let sy0 = (sy_fp >> 16) as usize;
        let sy1 = (sy0 + 1).min(sh.saturating_sub(1));
        let fy = (sy_fp & 0xFFFF) as u32;
        let iy = 65536 - fy;

        let row0 = sy0 * src_stride;
        let row1 = sy1 * src_stride;
        let dst_row = dy * dst_stride;

        for dx in 0..dw {
            let sx_fp = (dx as u64) * x_ratio;
            let sx0 = (sx_fp >> 16) as usize;
            let sx1 = (sx0 + 1).min(sw.saturating_sub(1));
            let fx = (sx_fp & 0xFFFF) as u32;
            let ix = 65536 - fx;

            let w00 = ((ix as u64 * iy as u64) >> 16) as u32;
            let w10 = ((fx as u64 * iy as u64) >> 16) as u32;
            let w01 = ((ix as u64 * fy as u64) >> 16) as u32;
            let w11 = 65536u32.saturating_sub(w00 + w10 + w01);

            let p00 = row0 + sx0 * 4;
            let p10 = row0 + sx1 * 4;
            let p01 = row1 + sx0 * 4;
            let p11 = row1 + sx1 * 4;
            let d = dst_row + dx * 4;

            for c in 0..3 {
                let v = src[p00 + c] as u32 * w00
                    + src[p10 + c] as u32 * w10
                    + src[p01 + c] as u32 * w01
                    + src[p11 + c] as u32 * w11;
                out[d + c] = (v >> 16) as u8;
            }
            out[d + 3] = 255;
        }
    }
    (out, dst_stride)
}

/// Converts BGRA (`B, G, R, A` byte order) into planar I420 (BT.601 limited/standard TV range)
/// for OpenH264. `width` and `height` MUST be even.
pub fn bgra_to_i420(bgra: &[u8], width: usize, height: usize, stride: usize, out: &mut [u8]) {
    let y_size = width * height;
    let uv_w = width / 2;
    let uv_size = uv_w * (height / 2);
    debug_assert!(out.len() >= y_size + uv_size * 2);

    let (y_plane, uv_planes) = out.split_at_mut(y_size);
    let (u_plane, v_plane) = uv_planes.split_at_mut(uv_size);

    for y in 0..height {
        let src_row = &bgra[y * stride..y * stride + width * 4];
        let y_row = &mut y_plane[y * width..(y + 1) * width];
        for x in 0..width {
            let off = x * 4;
            let b = src_row[off] as i32;
            let g = src_row[off + 1] as i32;
            let r = src_row[off + 2] as i32;
            let luma = ((66 * r + 129 * g + 25 * b + 128) >> 8) + 16;
            y_row[x] = luma.clamp(0, 255) as u8;
        }
    }

    for y in (0..height).step_by(2) {
        let r0 = &bgra[y * stride..y * stride + width * 4];
        let r1 = &bgra[(y + 1) * stride..(y + 1) * stride + width * 4];
        let uv_row = (y / 2) * uv_w;
        for x in (0..width).step_by(2) {
            let o0 = x * 4;
            let o1 = (x + 1) * 4;
            let b = (r0[o0] as i32 + r0[o1] as i32 + r1[o0] as i32 + r1[o1] as i32 + 2) >> 2;
            let g = (r0[o0 + 1] as i32
                + r0[o1 + 1] as i32
                + r1[o0 + 1] as i32
                + r1[o1 + 1] as i32
                + 2)
                >> 2;
            let r = (r0[o0 + 2] as i32
                + r0[o1 + 2] as i32
                + r1[o0 + 2] as i32
                + r1[o1 + 2] as i32
                + 2)
                >> 2;
            let u = ((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128;
            let v = ((112 * r - 94 * g - 18 * b + 128) >> 8) + 128;
            let idx = uv_row + (x / 2);
            u_plane[idx] = u.clamp(0, 255) as u8;
            v_plane[idx] = v.clamp(0, 255) as u8;
        }
    }
}

/// Encodes a BGRA frame into a standard baseline JPEG image using pure-Rust `jpeg-encoder`.
pub fn encode_jpeg_software(
    bgra: &[u8],
    width: u32,
    height: u32,
    stride: usize,
    quality: u8,
) -> Result<Vec<u8>, String> {
    let w = width as usize;
    let h = height as usize;
    let mut rgb = Vec::with_capacity(w * h * 3);
    for y in 0..h {
        let row = &bgra[y * stride..y * stride + w * 4];
        for px in row.chunks_exact(4) {
            rgb.push(px[2]); // R
            rgb.push(px[1]); // G
            rgb.push(px[0]); // B
        }
    }
    let mut out = Vec::with_capacity((w * h) / 6);
    let encoder = jpeg_encoder::Encoder::new(&mut out, quality.clamp(10, 98));
    encoder
        .encode(&rgb, width as u16, height as u16, jpeg_encoder::ColorType::Rgb)
        .map_err(|e| format!("JPEG encode failed: {e}"))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rd_protocol::parse_avcc_config;

    fn make_pattern_bgra(w: u32, h: u32, tick: u32) -> Vec<u8> {
        let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
        for y in 0..h as usize {
            for x in 0..w as usize {
                let off = (y * w as usize + x) * 4;
                buf[off] = (x % 256) as u8;
                buf[off + 1] = (y % 256) as u8;
                buf[off + 2] = ((x ^ y) % 256) as u8;
                buf[off + 3] = 255;
            }
        }
        // Move a small desktop-like cursor/window rectangle between ticks.
        let bx = ((tick as usize) * 16) % (w as usize - 32).max(1);
        let by = ((tick as usize) * 8) % (h as usize - 32).max(1);
        for y in by..(by + 24).min(h as usize) {
            for x in bx..(bx + 24).min(w as usize) {
                let off = (y * w as usize + x) * 4;
                buf[off] = 0x1B;
                buf[off + 1] = 0x58;
                buf[off + 2] = 0xF2;
                buf[off + 3] = 255;
            }
        }
        buf
    }

    #[test]
    fn openh264_emits_valid_avcc_keyframe_and_delta_frames() {
        let w = 320u32;
        let h = 180u32;
        let stride = (w as usize) * 4;
        let mut enc = OpenH264Encoder::new(w, h, 30, 800_000).expect("init openh264");

        let f1 = make_pattern_bgra(w, h, 1);
        let e1 = enc
            .encode_bgra(&f1, w, h, stride, 1000, true)
            .expect("encode keyframe")
            .expect("keyframe output");
        assert!(e1.is_keyframe);
        let avcc = e1.avcc_config.expect("avcC config on first keyframe");
        let parsed = parse_avcc_config(&avcc).expect("valid ISO 14496-15 avcC");
        assert_eq!(parsed.length_size_bytes, 4);
        assert!(!parsed.sps_list.is_empty());
        assert!(!parsed.pps_list.is_empty());
        assert!(!e1.payload.is_empty());

        let f2 = make_pattern_bgra(w, h, 2);
        let e2 = enc
            .encode_bgra(&f2, w, h, stride, 34_000, false)
            .expect("encode delta")
            .expect("delta output");
        assert!(!e2.is_keyframe, "second frame should be delta P-frame");
        assert!(!e2.payload.is_empty());
    }

    #[test]
    fn software_jpeg_produces_valid_soi_eoi_markers() {
        let w = 160u32;
        let h = 90u32;
        let bgra = make_pattern_bgra(w, h, 5);
        let jpg = encode_jpeg_software(&bgra, w, h, (w as usize) * 4, 75).expect("jpeg");
        assert!(jpg.len() > 100);
        assert_eq!(&jpg[0..2], &[0xFF, 0xD8]); // SOI
        assert_eq!(&jpg[jpg.len() - 2..], &[0xFF, 0xD9]); // EOI
    }
}
