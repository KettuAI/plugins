//! H.264 Annex-B <-> AVCC (4-byte BE length-prefixed) conversion and ISO/IEC 14496-15 `avcC`
//! (`AVCDecoderConfigurationRecord`) builder and parser.

use std::fmt;

pub const NAL_NON_IDR: u8 = 1;
pub const NAL_IDR: u8 = 5;
pub const NAL_SEI: u8 = 6;
pub const NAL_SPS: u8 = 7;
pub const NAL_PPS: u8 = 8;
pub const NAL_AUD: u8 = 9;

/// Parsed ISO/IEC 14496-15 `AVCDecoderConfigurationRecord`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AvccConfig {
    pub profile_indication: u8,
    pub profile_compatibility: u8,
    pub level_indication: u8,
    pub length_size_bytes: u8,
    pub sps_list: Vec<Vec<u8>>,
    pub pps_list: Vec<Vec<u8>>,
}

/// Result of converting an Annex-B H.264 access unit into 4-byte BE length-prefixed AVCC.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnnexBConversion {
    /// 4-byte Big-Endian length-prefixed AVCC sample payload (VCL + SEI NALs; excludes SPS/PPS/AUD).
    pub avcc_sample: Vec<u8>,
    /// Extracted SPS NAL units (without start codes), if present in this access unit.
    pub sps_list: Vec<Vec<u8>>,
    /// Extracted PPS NAL units (without start codes), if present in this access unit.
    pub pps_list: Vec<Vec<u8>>,
    /// True if the access unit contains at least one IDR slice (`nal_unit_type == 5`).
    pub is_keyframe: bool,
}

/// Errors produced when building or parsing AVCC structures.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AvccError {
    EmptySps,
    EmptyPps,
    SpsTooShort(usize),
    ParameterSetTooLarge(usize),
    TooManySps(usize),
    TooManyPps(usize),
    TruncatedRecord,
    UnsupportedConfigVersion(u8),
    InvalidLengthSize(u8),
    TruncatedAvccSample,
    EmptyNalUnit,
}

impl fmt::Display for AvccError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptySps => write!(f, "SPS parameter set list is empty"),
            Self::EmptyPps => write!(f, "PPS parameter set list is empty"),
            Self::SpsTooShort(n) => write!(f, "SPS is too short ({n} bytes, need >= 4)"),
            Self::ParameterSetTooLarge(n) => write!(f, "parameter set exceeds u16::MAX ({n} bytes)"),
            Self::TooManySps(n) => write!(f, "too many SPS entries ({n}, max 31)"),
            Self::TooManyPps(n) => write!(f, "too many PPS entries ({n}, max 255)"),
            Self::TruncatedRecord => write!(f, "avcC record is truncated"),
            Self::UnsupportedConfigVersion(v) => write!(f, "unsupported avcC version: {v}"),
            Self::InvalidLengthSize(n) => write!(f, "invalid AVCC NAL length size: {n}"),
            Self::TruncatedAvccSample => write!(f, "AVCC sample buffer is truncated"),
            Self::EmptyNalUnit => write!(f, "AVCC sample contains zero-length NAL unit"),
        }
    }
}

impl std::error::Error for AvccError {}

/// Returns the 5-bit H.264 NAL unit type (`nal[0] & 0x1F`), or `None` if empty.
pub fn nal_unit_type(nal: &[u8]) -> Option<u8> {
    nal.first().map(|b| b & 0x1F)
}

/// Strips a leading Annex-B start code (`00 00 01` or `00 00 00 01`), if present.
pub fn strip_annex_b_prefix(nal: &[u8]) -> &[u8] {
    if nal.starts_with(&[0, 0, 0, 1]) {
        &nal[4..]
    } else if nal.starts_with(&[0, 0, 1]) {
        &nal[3..]
    } else {
        nal
    }
}

/// Splits an Annex-B H.264 byte stream into individual raw NAL slices (without start codes).
pub fn split_annex_b_nals(data: &[u8]) -> Vec<&[u8]> {
    let mut starts: Vec<(usize, usize)> = Vec::new();
    let mut i = 0usize;
    let len = data.len();
    while i + 2 < len {
        if data[i] == 0 && data[i + 1] == 0 {
            if data[i + 2] == 1 {
                starts.push((i, i + 3));
                i += 3;
                continue;
            } else if i + 3 < len && data[i + 2] == 0 && data[i + 3] == 1 {
                starts.push((i, i + 4));
                i += 4;
                continue;
            }
        }
        i += 1;
    }

    if starts.is_empty() {
        return if data.is_empty() { Vec::new() } else { vec![data] };
    }

    let mut nals = Vec::with_capacity(starts.len());
    for idx in 0..starts.len() {
        let (_, body_start) = starts[idx];
        let mut body_end = if idx + 1 < starts.len() {
            starts[idx + 1].0
        } else {
            len
        };
        // Trim trailing zero bytes that may precede a 3-byte start code.
        while body_end > body_start && data[body_end - 1] == 0 {
            // Only trim zero padding if another start code follows; keep trailing zeros inside
            // actual NAL RBSP at end-of-stream unless they were part of 00 00 00 01 boundary.
            if idx + 1 < starts.len() {
                body_end -= 1;
            } else {
                break;
            }
        }
        if body_end > body_start {
            nals.push(&data[body_start..body_end]);
        }
    }
    nals
}

/// Builds an ISO/IEC 14496-15 `AVCDecoderConfigurationRecord` (`avcC`) from single SPS and PPS NALs.
/// Leading Annex-B start codes are stripped automatically if provided.
pub fn build_avcc_config(sps: &[u8], pps: &[u8]) -> Result<Vec<u8>, AvccError> {
    build_avcc_config_multi(&[sps], &[pps])
}

/// Builds an ISO/IEC 14496-15 `AVCDecoderConfigurationRecord` (`avcC`) from one or more SPS and PPS NALs.
pub fn build_avcc_config_multi<S: AsRef<[u8]>, P: AsRef<[u8]>>(
    sps_list: &[S],
    pps_list: &[P],
) -> Result<Vec<u8>, AvccError> {
    if sps_list.is_empty() {
        return Err(AvccError::EmptySps);
    }
    if pps_list.is_empty() {
        return Err(AvccError::EmptyPps);
    }
    if sps_list.len() > 31 {
        return Err(AvccError::TooManySps(sps_list.len()));
    }
    if pps_list.len() > 255 {
        return Err(AvccError::TooManyPps(pps_list.len()));
    }

    let cleaned_sps: Vec<&[u8]> = sps_list
        .iter()
        .map(|s| strip_annex_b_prefix(s.as_ref()))
        .collect();
    let cleaned_pps: Vec<&[u8]> = pps_list
        .iter()
        .map(|p| strip_annex_b_prefix(p.as_ref()))
        .collect();

    let first_sps = cleaned_sps[0];
    if first_sps.len() < 4 {
        return Err(AvccError::SpsTooShort(first_sps.len()));
    }
    for sps in &cleaned_sps {
        if sps.is_empty() {
            return Err(AvccError::SpsTooShort(0));
        }
        if sps.len() > u16::MAX as usize {
            return Err(AvccError::ParameterSetTooLarge(sps.len()));
        }
    }
    for pps in &cleaned_pps {
        if pps.is_empty() {
            return Err(AvccError::EmptyPps);
        }
        if pps.len() > u16::MAX as usize {
            return Err(AvccError::ParameterSetTooLarge(pps.len()));
        }
    }

    let total_sps_bytes: usize = cleaned_sps.iter().map(|s| 2 + s.len()).sum();
    let total_pps_bytes: usize = cleaned_pps.iter().map(|p| 2 + p.len()).sum();
    let mut out = Vec::with_capacity(7 + total_sps_bytes + total_pps_bytes);

    out.push(0x01); // configurationVersion = 1
    out.push(first_sps[1]); // AVCProfileIndication
    out.push(first_sps[2]); // profile_compatibility
    out.push(first_sps[3]); // AVCLevelIndication
    out.push(0xFF); // reserved (6 bits = 1) | lengthSizeMinusOne (2 bits = 3 -> 4 bytes)
    out.push(0xE0 | (cleaned_sps.len() as u8)); // reserved (3 bits = 1) | numOfSPS

    for sps in cleaned_sps {
        out.extend_from_slice(&(sps.len() as u16).to_be_bytes());
        out.extend_from_slice(sps);
    }

    out.push(cleaned_pps.len() as u8);
    for pps in cleaned_pps {
        out.extend_from_slice(&(pps.len() as u16).to_be_bytes());
        out.extend_from_slice(pps);
    }

    Ok(out)
}

/// Parses an ISO/IEC 14496-15 `AVCDecoderConfigurationRecord` (`avcC`).
pub fn parse_avcc_config(avcc: &[u8]) -> Result<AvccConfig, AvccError> {
    if avcc.len() < 7 {
        return Err(AvccError::TruncatedRecord);
    }
    if avcc[0] != 1 {
        return Err(AvccError::UnsupportedConfigVersion(avcc[0]));
    }
    let profile_indication = avcc[1];
    let profile_compatibility = avcc[2];
    let level_indication = avcc[3];
    let length_size_bytes = (avcc[4] & 0x03) + 1;
    let num_sps = (avcc[5] & 0x1F) as usize;
    let mut cursor = 6usize;

    let mut sps_list = Vec::with_capacity(num_sps);
    for _ in 0..num_sps {
        if cursor + 2 > avcc.len() {
            return Err(AvccError::TruncatedRecord);
        }
        let len = u16::from_be_bytes([avcc[cursor], avcc[cursor + 1]]) as usize;
        cursor += 2;
        if cursor + len > avcc.len() {
            return Err(AvccError::TruncatedRecord);
        }
        sps_list.push(avcc[cursor..cursor + len].to_vec());
        cursor += len;
    }

    if cursor >= avcc.len() {
        return Err(AvccError::TruncatedRecord);
    }
    let num_pps = avcc[cursor] as usize;
    cursor += 1;

    let mut pps_list = Vec::with_capacity(num_pps);
    for _ in 0..num_pps {
        if cursor + 2 > avcc.len() {
            return Err(AvccError::TruncatedRecord);
        }
        let len = u16::from_be_bytes([avcc[cursor], avcc[cursor + 1]]) as usize;
        cursor += 2;
        if cursor + len > avcc.len() {
            return Err(AvccError::TruncatedRecord);
        }
        pps_list.push(avcc[cursor..cursor + len].to_vec());
        cursor += len;
    }

    Ok(AvccConfig {
        profile_indication,
        profile_compatibility,
        level_indication,
        length_size_bytes,
        sps_list,
        pps_list,
    })
}

/// Formats a WebCodecs/RFC 6381 codec string (e.g. `avc1.42e01f`) from an `avcC` record.
pub fn avcc_codec_string(avcc: &[u8]) -> Option<String> {
    if avcc.len() < 4 || avcc[0] != 1 {
        return None;
    }
    Some(format!("avc1.{:02x}{:02x}{:02x}", avcc[1], avcc[2], avcc[3]))
}

/// Converts an Annex-B H.264 access unit into a 4-byte BE length-prefixed AVCC sample while
/// extracting out-of-band SPS/PPS parameter sets and detecting IDR keyframes.
pub fn annex_b_to_avcc_sample(annex_b: &[u8]) -> AnnexBConversion {
    let nals = split_annex_b_nals(annex_b);
    let mut sps_list = Vec::new();
    let mut pps_list = Vec::new();
    let mut avcc_sample = Vec::with_capacity(annex_b.len() + 16);
    let mut is_keyframe = false;

    for nal in nals {
        let Some(nal_type) = nal_unit_type(nal) else {
            continue;
        };
        match nal_type {
            NAL_SPS => sps_list.push(nal.to_vec()),
            NAL_PPS => pps_list.push(nal.to_vec()),
            NAL_AUD => {} // Strip access unit delimiters from AVCC sample payload.
            _ => {
                if nal_type == NAL_IDR {
                    is_keyframe = true;
                }
                avcc_sample.extend_from_slice(&(nal.len() as u32).to_be_bytes());
                avcc_sample.extend_from_slice(nal);
            }
        }
    }

    AnnexBConversion {
        avcc_sample,
        sps_list,
        pps_list,
        is_keyframe,
    }
}

/// Converts a 4-byte BE length-prefixed AVCC sample back into Annex-B (`00 00 00 01`) byte stream.
pub fn avcc_to_annex_b(avcc_sample: &[u8]) -> Result<Vec<u8>, AvccError> {
    let mut cursor = 0usize;
    let mut out = Vec::with_capacity(avcc_sample.len());
    while cursor < avcc_sample.len() {
        if cursor + 4 > avcc_sample.len() {
            return Err(AvccError::TruncatedAvccSample);
        }
        let nal_len = u32::from_be_bytes([
            avcc_sample[cursor],
            avcc_sample[cursor + 1],
            avcc_sample[cursor + 2],
            avcc_sample[cursor + 3],
        ]) as usize;
        cursor += 4;
        if nal_len == 0 {
            return Err(AvccError::EmptyNalUnit);
        }
        if cursor + nal_len > avcc_sample.len() {
            return Err(AvccError::TruncatedAvccSample);
        }
        out.extend_from_slice(&[0x00, 0x00, 0x00, 0x01]);
        out.extend_from_slice(&avcc_sample[cursor..cursor + nal_len]);
        cursor += nal_len;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_SPS: &[u8] = &[0x67, 0x42, 0xE0, 0x1F, 0xDA, 0x01, 0x40, 0x16, 0xEC, 0x04, 0x40];
    const SAMPLE_PPS: &[u8] = &[0x68, 0xCE, 0x3C, 0x80];
    const SAMPLE_IDR: &[u8] = &[0x65, 0x88, 0x84, 0x21, 0xA0, 0x01, 0x02, 0x03];
    const SAMPLE_DELTA: &[u8] = &[0x41, 0x9A, 0x24, 0x6C, 0x45];

    #[test]
    fn builds_and_parses_avcc_record() {
        let avcc = build_avcc_config(SAMPLE_SPS, SAMPLE_PPS).expect("build avcC");
        assert_eq!(avcc[0], 1);
        assert_eq!(avcc[1], 0x42);
        assert_eq!(avcc[2], 0xE0);
        assert_eq!(avcc[3], 0x1F);
        assert_eq!(avcc[4], 0xFF);
        assert_eq!(avcc[5], 0xE1);
        assert_eq!(avcc_codec_string(&avcc).as_deref(), Some("avc1.42e01f"));

        let parsed = parse_avcc_config(&avcc).expect("parse avcC");
        assert_eq!(parsed.profile_indication, 0x42);
        assert_eq!(parsed.profile_compatibility, 0xE0);
        assert_eq!(parsed.level_indication, 0x1F);
        assert_eq!(parsed.length_size_bytes, 4);
        assert_eq!(parsed.sps_list, vec![SAMPLE_SPS.to_vec()]);
        assert_eq!(parsed.pps_list, vec![SAMPLE_PPS.to_vec()]);
    }

    #[test]
    fn converts_annex_b_keyframe_and_delta_to_avcc_and_back() {
        let mut annex_b = Vec::new();
        annex_b.extend_from_slice(&[0, 0, 0, 1]);
        annex_b.extend_from_slice(SAMPLE_SPS);
        annex_b.extend_from_slice(&[0, 0, 1]); // 3-byte start code mixed in
        annex_b.extend_from_slice(SAMPLE_PPS);
        annex_b.extend_from_slice(&[0, 0, 0, 1, 0x09, 0xF0]); // AUD stripped
        annex_b.extend_from_slice(&[0, 0, 0, 1]);
        annex_b.extend_from_slice(SAMPLE_IDR);

        let conv = annex_b_to_avcc_sample(&annex_b);
        assert!(conv.is_keyframe);
        assert_eq!(conv.sps_list, vec![SAMPLE_SPS.to_vec()]);
        assert_eq!(conv.pps_list, vec![SAMPLE_PPS.to_vec()]);
        assert_eq!(conv.avcc_sample.len(), 4 + SAMPLE_IDR.len());
        assert_eq!(&conv.avcc_sample[..4], &(SAMPLE_IDR.len() as u32).to_be_bytes());
        assert_eq!(&conv.avcc_sample[4..], SAMPLE_IDR);

        let back = avcc_to_annex_b(&conv.avcc_sample).expect("to annex b");
        assert_eq!(&back[..4], &[0, 0, 0, 1]);
        assert_eq!(&back[4..], SAMPLE_IDR);

        let mut delta_stream = vec![0, 0, 0, 1];
        delta_stream.extend_from_slice(SAMPLE_DELTA);
        let delta_conv = annex_b_to_avcc_sample(&delta_stream);
        assert!(!delta_conv.is_keyframe);
        assert!(delta_conv.sps_list.is_empty());
        assert!(delta_conv.pps_list.is_empty());
        assert_eq!(&delta_conv.avcc_sample[4..], SAMPLE_DELTA);
    }
}
