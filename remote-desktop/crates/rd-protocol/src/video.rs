//! 24-byte Big-Endian binary video packet framing for the `rd/video` channel.

use bytes::{BufMut, Bytes, BytesMut};
use std::fmt;

/// Current binary video header protocol version.
pub const VIDEO_PROTOCOL_VERSION: u8 = 1;

/// Fixed size of the `rd/video` frame header in bytes.
pub const VIDEO_HEADER_BYTES: usize = 24;

/// Maximum permitted display index (0..=15).
pub const MAX_DISPLAY_INDEX: u8 = 15;

/// Maximum permitted video payload length (4 MiB).
pub const MAX_VIDEO_PAYLOAD_BYTES: usize = 4 * 1024 * 1024;

/// Header flag bit 0: pointer cursor is composited into the captured video frame.
pub const FLAG_CURSOR_INCLUDED: u8 = 0x01;

/// Header flag bit 1: frame was compressed by a hardware video encoder.
pub const FLAG_HARDWARE_ENCODED: u8 = 0x02;

/// Video frame payload kind carried in byte 1 of the 24-byte header.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum FrameKind {
    /// ISO/IEC 14496-15 AVCDecoderConfigurationRecord (`avcC`).
    H264Config = 0x01,
    /// 4-byte BE length-prefixed AVCC IDR access unit.
    H264Key = 0x02,
    /// 4-byte BE length-prefixed AVCC non-IDR access unit.
    H264Delta = 0x03,
    /// Complete baseline JPEG image bytes for fallback transport.
    JpegFrame = 0x10,
}

impl FrameKind {
    /// Parses a wire `frameKind` byte.
    pub fn from_u8(value: u8) -> Result<Self, VideoProtocolError> {
        match value {
            0x01 => Ok(Self::H264Config),
            0x02 => Ok(Self::H264Key),
            0x03 => Ok(Self::H264Delta),
            0x10 => Ok(Self::JpegFrame),
            other => Err(VideoProtocolError::UnknownFrameKind(other)),
        }
    }

    /// Returns true if this packet is an out-of-band decoder configuration record.
    pub fn is_config(self) -> bool {
        matches!(self, Self::H264Config)
    }

    /// Returns true if this packet can start decoding without prior reference frames.
    pub fn is_keyframe(self) -> bool {
        matches!(self, Self::H264Key | Self::JpegFrame)
    }
}

/// Decoded 24-byte `rd/video` header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoFrameHeader {
    pub version: u8,
    pub frame_kind: FrameKind,
    pub display_index: u8,
    pub flags: u8,
    pub seq: u32,
    pub timestamp_us: u64,
    pub width: u16,
    pub height: u16,
    pub payload_length: u32,
}

impl VideoFrameHeader {
    /// Creates a validated header for version 1.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        frame_kind: FrameKind,
        display_index: u8,
        cursor_included: bool,
        hardware_encoded: bool,
        seq: u32,
        timestamp_us: u64,
        width: u16,
        height: u16,
        payload_length: u32,
    ) -> Self {
        let mut flags = 0u8;
        if cursor_included {
            flags |= FLAG_CURSOR_INCLUDED;
        }
        if hardware_encoded {
            flags |= FLAG_HARDWARE_ENCODED;
        }
        Self {
            version: VIDEO_PROTOCOL_VERSION,
            frame_kind,
            display_index,
            flags,
            seq,
            timestamp_us,
            width,
            height,
            payload_length,
        }
    }

    pub fn cursor_included(&self) -> bool {
        (self.flags & FLAG_CURSOR_INCLUDED) != 0
    }

    pub fn hardware_encoded(&self) -> bool {
        (self.flags & FLAG_HARDWARE_ENCODED) != 0
    }
}

/// Complete binary `rd/video` packet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoPacket {
    pub header: VideoFrameHeader,
    pub payload: Vec<u8>,
}

/// Errors encountered while encoding or decoding `rd/video` binary packets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VideoProtocolError {
    TruncatedHeader(usize),
    UnsupportedVersion(u8),
    UnknownFrameKind(u8),
    InvalidDisplayIndex(u8),
    PayloadTooLarge(usize),
    LengthMismatch { header: u32, actual: usize },
}

impl fmt::Display for VideoProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TruncatedHeader(n) => {
                write!(f, "video header truncated: got {n} bytes, need {VIDEO_HEADER_BYTES}")
            }
            Self::UnsupportedVersion(v) => write!(f, "unsupported video header version: {v}"),
            Self::UnknownFrameKind(k) => write!(f, "unknown video frame kind: 0x{k:02x}"),
            Self::InvalidDisplayIndex(d) => write!(f, "invalid display index: {d}"),
            Self::PayloadTooLarge(n) => {
                write!(f, "video payload length {n} exceeds limit {MAX_VIDEO_PAYLOAD_BYTES}")
            }
            Self::LengthMismatch { header, actual } => {
                write!(f, "video payload length mismatch: header={header}, actual={actual}")
            }
        }
    }
}

impl std::error::Error for VideoProtocolError {}

/// Encodes a 24-byte Big-Endian `rd/video` header.
pub fn encode_video_header(header: &VideoFrameHeader) -> Result<[u8; VIDEO_HEADER_BYTES], VideoProtocolError> {
    if header.version != VIDEO_PROTOCOL_VERSION {
        return Err(VideoProtocolError::UnsupportedVersion(header.version));
    }
    if header.display_index > MAX_DISPLAY_INDEX {
        return Err(VideoProtocolError::InvalidDisplayIndex(header.display_index));
    }
    if header.payload_length as usize > MAX_VIDEO_PAYLOAD_BYTES {
        return Err(VideoProtocolError::PayloadTooLarge(header.payload_length as usize));
    }
    let mut out = [0u8; VIDEO_HEADER_BYTES];
    out[0] = header.version;
    out[1] = header.frame_kind as u8;
    out[2] = header.display_index;
    out[3] = header.flags;
    out[4..8].copy_from_slice(&header.seq.to_be_bytes());
    out[8..16].copy_from_slice(&header.timestamp_us.to_be_bytes());
    out[16..18].copy_from_slice(&header.width.to_be_bytes());
    out[18..20].copy_from_slice(&header.height.to_be_bytes());
    out[20..24].copy_from_slice(&header.payload_length.to_be_bytes());
    Ok(out)
}

/// Decodes a 24-byte Big-Endian `rd/video` header.
pub fn decode_video_header(bytes: &[u8]) -> Result<VideoFrameHeader, VideoProtocolError> {
    if bytes.len() < VIDEO_HEADER_BYTES {
        return Err(VideoProtocolError::TruncatedHeader(bytes.len()));
    }
    let version = bytes[0];
    if version != VIDEO_PROTOCOL_VERSION {
        return Err(VideoProtocolError::UnsupportedVersion(version));
    }
    let frame_kind = FrameKind::from_u8(bytes[1])?;
    let display_index = bytes[2];
    if display_index > MAX_DISPLAY_INDEX {
        return Err(VideoProtocolError::InvalidDisplayIndex(display_index));
    }
    let flags = bytes[3];
    let seq = u32::from_be_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let timestamp_us = u64::from_be_bytes([
        bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15],
    ]);
    let width = u16::from_be_bytes([bytes[16], bytes[17]]);
    let height = u16::from_be_bytes([bytes[18], bytes[19]]);
    let payload_length = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    if payload_length as usize > MAX_VIDEO_PAYLOAD_BYTES {
        return Err(VideoProtocolError::PayloadTooLarge(payload_length as usize));
    }
    Ok(VideoFrameHeader {
        version,
        frame_kind,
        display_index,
        flags,
        seq,
        timestamp_us,
        width,
        height,
        payload_length,
    })
}

/// Encodes a header and payload into a contiguous wire buffer.
pub fn encode_video_packet(
    header: &VideoFrameHeader,
    payload: &[u8],
) -> Result<Vec<u8>, VideoProtocolError> {
    Ok(encode_video_packet_bytes(header, payload)?.to_vec())
}

/// Encodes a header and payload directly into a zero-copy `Bytes` buffer.
pub fn encode_video_packet_bytes(
    header: &VideoFrameHeader,
    payload: &[u8],
) -> Result<Bytes, VideoProtocolError> {
    if payload.len() > MAX_VIDEO_PAYLOAD_BYTES {
        return Err(VideoProtocolError::PayloadTooLarge(payload.len()));
    }
    if header.payload_length as usize != payload.len() {
        return Err(VideoProtocolError::LengthMismatch {
            header: header.payload_length,
            actual: payload.len(),
        });
    }
    let hdr = encode_video_header(header)?;
    let mut buf = BytesMut::with_capacity(VIDEO_HEADER_BYTES + payload.len());
    buf.put_slice(&hdr);
    buf.put_slice(payload);
    Ok(buf.freeze())
}

/// Incremental streaming decoder for `rd/video` binary packets split across Stream Bus `DATA` chunks.
#[derive(Debug, Default)]
pub struct VideoPacketDecoder {
    buf: Vec<u8>,
}

impl VideoPacketDecoder {
    pub fn new() -> Self {
        Self { buf: Vec::new() }
    }

    /// Feeds incoming bytes and extracts all complete video packets in order.
    pub fn push(&mut self, chunk: &[u8]) -> Result<Vec<VideoPacket>, VideoProtocolError> {
        if !chunk.is_empty() {
            self.buf.extend_from_slice(chunk);
        }
        let mut packets = Vec::new();
        let mut offset = 0usize;
        while self.buf.len() - offset >= VIDEO_HEADER_BYTES {
            let header = decode_video_header(&self.buf[offset..offset + VIDEO_HEADER_BYTES])?;
            let total = VIDEO_HEADER_BYTES + header.payload_length as usize;
            if self.buf.len() - offset < total {
                break;
            }
            let payload =
                self.buf[offset + VIDEO_HEADER_BYTES..offset + total].to_vec();
            packets.push(VideoPacket { header, payload });
            offset += total;
        }
        if offset > 0 {
            self.buf.drain(..offset);
        }
        Ok(packets)
    }

    pub fn buffered_bytes(&self) -> usize {
        self.buf.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_24_byte_be_header_exact_offsets() {
        let payload = vec![0xDE, 0xAD, 0xBE, 0xEF, 0x42];
        let hdr = VideoFrameHeader::new(
            FrameKind::H264Key,
            2,
            true,
            true,
            0x0102_0304,
            0x1122_3344_5566_7788,
            2560,
            1440,
            payload.len() as u32,
        );
        let wire = encode_video_packet(&hdr, &payload).expect("encode");
        assert_eq!(wire.len(), 24 + 5);
        assert_eq!(wire[0], 1); // version
        assert_eq!(wire[1], 0x02); // H264_KEY
        assert_eq!(wire[2], 2); // displayIndex
        assert_eq!(wire[3], FLAG_CURSOR_INCLUDED | FLAG_HARDWARE_ENCODED);
        assert_eq!(&wire[4..8], &[0x01, 0x02, 0x03, 0x04]);
        assert_eq!(&wire[8..16], &[0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]);
        assert_eq!(&wire[16..18], &2560u16.to_be_bytes());
        assert_eq!(&wire[18..20], &1440u16.to_be_bytes());
        assert_eq!(&wire[20..24], &5u32.to_be_bytes());
        assert_eq!(&wire[24..], payload.as_slice());

        let decoded = decode_video_header(&wire).expect("decode");
        assert_eq!(decoded, hdr);
        assert!(decoded.cursor_included());
        assert!(decoded.hardware_encoded());
    }

    #[test]
    fn incremental_decoder_handles_arbitrary_splits() {
        let p1 = vec![1u8; 32];
        let p2 = vec![2u8; 48];
        let h1 = VideoFrameHeader::new(FrameKind::H264Config, 0, false, false, 1, 100, 1280, 720, 32);
        let h2 = VideoFrameHeader::new(FrameKind::JpegFrame, 1, true, false, 2, 200, 1280, 720, 48);
        let mut combined = encode_video_packet(&h1, &p1).unwrap();
        combined.extend_from_slice(&encode_video_packet(&h2, &p2).unwrap());

        let mut dec = VideoPacketDecoder::new();
        let mut out = Vec::new();
        for chunk in combined.chunks(7) {
            out.extend(dec.push(chunk).unwrap());
        }
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].header, h1);
        assert_eq!(out[0].payload, p1);
        assert_eq!(out[1].header, h2);
        assert_eq!(out[1].payload, p2);
        assert_eq!(dec.buffered_bytes(), 0);
    }

    #[test]
    fn rejects_invalid_fields() {
        let mut bad = [0u8; 24];
        bad[0] = 2;
        assert_eq!(decode_video_header(&bad), Err(VideoProtocolError::UnsupportedVersion(2)));

        bad[0] = 1;
        bad[1] = 0x99;
        assert_eq!(decode_video_header(&bad), Err(VideoProtocolError::UnknownFrameKind(0x99)));

        bad[1] = 0x01;
        bad[2] = 16;
        assert_eq!(decode_video_header(&bad), Err(VideoProtocolError::InvalidDisplayIndex(16)));

        bad[2] = 0;
        bad[20..24].copy_from_slice(&((MAX_VIDEO_PAYLOAD_BYTES + 1) as u32).to_be_bytes());
        assert_eq!(
            decode_video_header(&bad),
            Err(VideoProtocolError::PayloadTooLarge(MAX_VIDEO_PAYLOAD_BYTES + 1))
        );
    }
}
