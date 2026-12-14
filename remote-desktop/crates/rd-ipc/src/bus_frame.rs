//! Exact binary framing for the Kettu local Stream Bus (`KS` v1).

use bytes::Bytes;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fmt;

/// Magic header prefix (`"KS"`).
pub const BUS_MAGIC: [u8; 2] = [0x4B, 0x53];

/// Local Stream Bus binary framing version.
pub const BUS_PROTOCOL_VERSION: u8 = 1;

/// Fixed 12-byte Stream Bus frame header length.
pub const BUS_HEADER_BYTES: usize = 12;

/// Exact byte length of the one-time socket authentication token.
pub const PLUGIN_STREAM_TOKEN_BYTES: usize = 32;

/// Maximum binary payload per Stream Bus `DATA` frame (256 KiB).
pub const MAX_BUS_FRAME_PAYLOAD_BYTES: usize = 256 * 1024;

/// Maximum JSON payload for `OPEN`, `ACK`, `CANCEL`, `ERROR` control frames (32 KiB).
pub const MAX_BUS_CONTROL_PAYLOAD_BYTES: usize = 32 * 1024;

/// Default logical stream flow-control window (512 KiB).
pub const DEFAULT_STREAM_WINDOW_BYTES: u32 = 512 * 1024;

/// Maximum logical stream flow-control window (2 MiB).
pub const MAX_STREAM_WINDOW_BYTES: u32 = 2 * 1024 * 1024;

/// Stream Bus frame type byte.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum BusFrameType {
    Open = 0x01,
    Ack = 0x02,
    Data = 0x03,
    Credit = 0x04,
    End = 0x05,
    Cancel = 0x06,
    Error = 0x07,
}

impl BusFrameType {
    pub fn from_u8(value: u8) -> Result<Self, BusProtocolError> {
        match value {
            0x01 => Ok(Self::Open),
            0x02 => Ok(Self::Ack),
            0x03 => Ok(Self::Data),
            0x04 => Ok(Self::Credit),
            0x05 => Ok(Self::End),
            0x06 => Ok(Self::Cancel),
            0x07 => Ok(Self::Error),
            other => Err(BusProtocolError::UnknownFrameType(other)),
        }
    }

    pub fn max_payload_bytes(self) -> usize {
        match self {
            Self::Data => MAX_BUS_FRAME_PAYLOAD_BYTES,
            Self::Credit => 4,
            Self::End => 0,
            Self::Open | Self::Ack | Self::Cancel | Self::Error => MAX_BUS_CONTROL_PAYLOAD_BYTES,
        }
    }
}

/// Decoded Stream Bus binary frame with zero-copy `Bytes` payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BusFrame {
    pub frame_type: BusFrameType,
    pub stream_id: u32,
    pub payload: Bytes,
}

/// Standardized host/plugin error payload carried on `ACK`, `CANCEL`, or `ERROR`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortError {
    pub code: String,
    pub message: String,
}

impl PortError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

/// `OPEN` frame JSON metadata.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPayload {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_id: Option<String>,
    pub channel: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub init_window: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<BTreeMap<String, Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_device_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_device_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
}

impl OpenPayload {
    /// Extracts `meta.viewerId` if present as a non-empty string.
    pub fn viewer_id(&self) -> Option<&str> {
        self.meta
            .as_ref()
            .and_then(|m| m.get("viewerId"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
    }
}

/// `ACK` frame JSON payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AckPayload {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub init_window: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<PortError>,
}

impl AckPayload {
    pub fn ok(init_window: u32) -> Self {
        Self {
            ok: true,
            init_window: Some(init_window),
            error: None,
        }
    }

    pub fn reject(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            ok: false,
            init_window: None,
            error: Some(PortError::new(code, message)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BusProtocolError {
    InvalidMagic([u8; 2]),
    UnsupportedVersion(u8),
    UnknownFrameType(u8),
    InvalidStreamId(u32),
    PayloadTooLarge { got: usize, max: usize },
    InvalidCreditPayload(usize),
    NonEmptyEndPayload(usize),
    InvalidTokenHex(String),
    InvalidJson(String),
}

impl fmt::Display for BusProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidMagic(m) => write!(f, "invalid stream bus magic: {:02x} {:02x}", m[0], m[1]),
            Self::UnsupportedVersion(v) => write!(f, "unsupported stream bus version: {v}"),
            Self::UnknownFrameType(t) => write!(f, "unknown stream bus frame type: 0x{t:02x}"),
            Self::InvalidStreamId(id) => write!(f, "invalid stream id: {id}"),
            Self::PayloadTooLarge { got, max } => {
                write!(f, "stream bus frame payload {got} exceeds limit {max}")
            }
            Self::InvalidCreditPayload(n) => {
                write!(f, "CREDIT frame payload must be 4 bytes, got {n}")
            }
            Self::NonEmptyEndPayload(n) => write!(f, "END frame payload must be empty, got {n}"),
            Self::InvalidTokenHex(reason) => write!(f, "invalid 32-byte token hex: {reason}"),
            Self::InvalidJson(reason) => write!(f, "invalid stream bus JSON payload: {reason}"),
        }
    }
}

impl std::error::Error for BusProtocolError {}

/// Decodes a 64-character hexadecimal string into the exact 32-byte raw session token.
pub fn decode_hex_token_32(token_hex: &str) -> Result<[u8; PLUGIN_STREAM_TOKEN_BYTES], BusProtocolError> {
    let trimmed = token_hex.trim();
    if trimmed.len() != PLUGIN_STREAM_TOKEN_BYTES * 2 {
        return Err(BusProtocolError::InvalidTokenHex(format!(
            "expected {} hex chars, got {}",
            PLUGIN_STREAM_TOKEN_BYTES * 2,
            trimmed.len()
        )));
    }
    let bytes = trimmed.as_bytes();
    let mut out = [0u8; PLUGIN_STREAM_TOKEN_BYTES];
    for i in 0..PLUGIN_STREAM_TOKEN_BYTES {
        let hi = decode_hex_nibble(bytes[i * 2])
            .ok_or_else(|| BusProtocolError::InvalidTokenHex("non-hex character".into()))?;
        let lo = decode_hex_nibble(bytes[i * 2 + 1])
            .ok_or_else(|| BusProtocolError::InvalidTokenHex("non-hex character".into()))?;
        out[i] = (hi << 4) | lo;
    }
    Ok(out)
}

fn decode_hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Encodes a `CREDIT` increment as a 4-byte Big-Endian unsigned integer.
pub fn encode_credit_payload(add_bytes: u32) -> [u8; 4] {
    add_bytes.to_be_bytes()
}

/// Decodes a 4-byte Big-Endian `CREDIT` payload (must be within `1..=MAX_STREAM_WINDOW_BYTES`).
pub fn decode_credit_payload(payload: &[u8]) -> Option<u32> {
    if payload.len() != 4 {
        return None;
    }
    let value = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
    if value >= 1 && value <= MAX_STREAM_WINDOW_BYTES {
        Some(value)
    } else {
        None
    }
}

pub fn encode_open_payload(payload: &OpenPayload) -> Result<Vec<u8>, BusProtocolError> {
    let bytes = serde_json::to_vec(payload)
        .map_err(|e| BusProtocolError::InvalidJson(e.to_string()))?;
    if bytes.len() > MAX_BUS_CONTROL_PAYLOAD_BYTES {
        return Err(BusProtocolError::PayloadTooLarge {
            got: bytes.len(),
            max: MAX_BUS_CONTROL_PAYLOAD_BYTES,
        });
    }
    Ok(bytes)
}

pub fn decode_open_payload(payload: &[u8]) -> Result<OpenPayload, BusProtocolError> {
    if payload.is_empty() || payload.len() > MAX_BUS_CONTROL_PAYLOAD_BYTES {
        return Err(BusProtocolError::PayloadTooLarge {
            got: payload.len(),
            max: MAX_BUS_CONTROL_PAYLOAD_BYTES,
        });
    }
    serde_json::from_slice(payload).map_err(|e| BusProtocolError::InvalidJson(e.to_string()))
}

pub fn encode_ack_payload(payload: &AckPayload) -> Result<Vec<u8>, BusProtocolError> {
    let bytes = serde_json::to_vec(payload)
        .map_err(|e| BusProtocolError::InvalidJson(e.to_string()))?;
    if bytes.len() > MAX_BUS_CONTROL_PAYLOAD_BYTES {
        return Err(BusProtocolError::PayloadTooLarge {
            got: bytes.len(),
            max: MAX_BUS_CONTROL_PAYLOAD_BYTES,
        });
    }
    Ok(bytes)
}

pub fn decode_ack_payload(payload: &[u8]) -> Result<AckPayload, BusProtocolError> {
    if payload.is_empty() || payload.len() > MAX_BUS_CONTROL_PAYLOAD_BYTES {
        return Err(BusProtocolError::PayloadTooLarge {
            got: payload.len(),
            max: MAX_BUS_CONTROL_PAYLOAD_BYTES,
        });
    }
    serde_json::from_slice(payload).map_err(|e| BusProtocolError::InvalidJson(e.to_string()))
}

pub fn encode_error_payload(error: Option<&PortError>) -> Result<Vec<u8>, BusProtocolError> {
    match error {
        None => Ok(Vec::new()),
        Some(err) => {
            let bytes = serde_json::to_vec(err)
                .map_err(|e| BusProtocolError::InvalidJson(e.to_string()))?;
            if bytes.len() > MAX_BUS_CONTROL_PAYLOAD_BYTES {
                return Err(BusProtocolError::PayloadTooLarge {
                    got: bytes.len(),
                    max: MAX_BUS_CONTROL_PAYLOAD_BYTES,
                });
            }
            Ok(bytes)
        }
    }
}

/// Validates and encodes only the 12-byte `KS` v1 Stream Bus frame header for zero-copy vectored writes.
pub fn encode_bus_header(
    frame_type: BusFrameType,
    stream_id: u32,
    payload_len: usize,
) -> Result<[u8; BUS_HEADER_BYTES], BusProtocolError> {
    if frame_type != BusFrameType::Error && stream_id == 0 {
        return Err(BusProtocolError::InvalidStreamId(0));
    }
    if frame_type == BusFrameType::Credit && payload_len != 4 {
        return Err(BusProtocolError::InvalidCreditPayload(payload_len));
    }
    if frame_type == BusFrameType::End && payload_len != 0 {
        return Err(BusProtocolError::NonEmptyEndPayload(payload_len));
    }
    let max = frame_type.max_payload_bytes();
    if payload_len > max {
        return Err(BusProtocolError::PayloadTooLarge {
            got: payload_len,
            max,
        });
    }

    let mut hdr = [0u8; BUS_HEADER_BYTES];
    hdr[0] = BUS_MAGIC[0];
    hdr[1] = BUS_MAGIC[1];
    hdr[2] = BUS_PROTOCOL_VERSION;
    hdr[3] = frame_type as u8;
    hdr[4..8].copy_from_slice(&stream_id.to_be_bytes());
    hdr[8..12].copy_from_slice(&(payload_len as u32).to_be_bytes());
    Ok(hdr)
}

/// Encodes a single `KS` v1 Stream Bus frame (12-byte header + payload).
pub fn encode_bus_frame(frame: &BusFrame) -> Result<Vec<u8>, BusProtocolError> {
    let hdr = encode_bus_header(frame.frame_type, frame.stream_id, frame.payload.len())?;
    let mut out = Vec::with_capacity(BUS_HEADER_BYTES + frame.payload.len());
    out.extend_from_slice(&hdr);
    out.extend_from_slice(&frame.payload);
    Ok(out)
}

/// Incremental streaming decoder for `KS` v1 Stream Bus binary frames.
#[derive(Debug, Default)]
pub struct BusFrameDecoder {
    buf: Vec<u8>,
    failed: bool,
}

impl BusFrameDecoder {
    pub fn new() -> Self {
        Self {
            buf: Vec::new(),
            failed: false,
        }
    }

    pub fn push(&mut self, chunk: &[u8]) -> Result<Vec<BusFrame>, BusProtocolError> {
        if self.failed {
            return Err(BusProtocolError::InvalidMagic([0, 0]));
        }
        if !chunk.is_empty() {
            self.buf.extend_from_slice(chunk);
        }
        let mut frames = Vec::new();
        let mut offset = 0usize;

        while self.buf.len() - offset >= BUS_HEADER_BYTES {
            let magic = [self.buf[offset], self.buf[offset + 1]];
            if magic != BUS_MAGIC {
                self.failed = true;
                self.buf.clear();
                return Err(BusProtocolError::InvalidMagic(magic));
            }
            let version = self.buf[offset + 2];
            if version != BUS_PROTOCOL_VERSION {
                self.failed = true;
                self.buf.clear();
                return Err(BusProtocolError::UnsupportedVersion(version));
            }
            let frame_type = match BusFrameType::from_u8(self.buf[offset + 3]) {
                Ok(t) => t,
                Err(e) => {
                    self.failed = true;
                    self.buf.clear();
                    return Err(e);
                }
            };
            let stream_id = u32::from_be_bytes([
                self.buf[offset + 4],
                self.buf[offset + 5],
                self.buf[offset + 6],
                self.buf[offset + 7],
            ]);
            let payload_len = u32::from_be_bytes([
                self.buf[offset + 8],
                self.buf[offset + 9],
                self.buf[offset + 10],
                self.buf[offset + 11],
            ]) as usize;

            if frame_type != BusFrameType::Error && stream_id == 0 {
                self.failed = true;
                self.buf.clear();
                return Err(BusProtocolError::InvalidStreamId(0));
            }
            if frame_type == BusFrameType::Credit && payload_len != 4 {
                self.failed = true;
                self.buf.clear();
                return Err(BusProtocolError::InvalidCreditPayload(payload_len));
            }
            if frame_type == BusFrameType::End && payload_len != 0 {
                self.failed = true;
                self.buf.clear();
                return Err(BusProtocolError::NonEmptyEndPayload(payload_len));
            }
            let max = frame_type.max_payload_bytes();
            if payload_len > max {
                self.failed = true;
                self.buf.clear();
                return Err(BusProtocolError::PayloadTooLarge {
                    got: payload_len,
                    max,
                });
            }

            let total = BUS_HEADER_BYTES + payload_len;
            if self.buf.len() - offset < total {
                break;
            }
            let payload = Bytes::copy_from_slice(&self.buf[offset + BUS_HEADER_BYTES..offset + total]);
            frames.push(BusFrame {
                frame_type,
                stream_id,
                payload,
            });
            offset += total;
        }

        if offset > 0 {
            self.buf.drain(..offset);
        }
        Ok(frames)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_bus_frames_and_credit_u32_be() {
        let open = BusFrame {
            frame_type: BusFrameType::Open,
            stream_id: 2,
            payload: Bytes::from(
                encode_open_payload(&OpenPayload {
                    host_id: None,
                    plugin_id: None,
                    channel: "rd/control".into(),
                    init_window: Some(262_144),
                    meta: Some(BTreeMap::from([("viewerId".into(), Value::String("v1".into()))])),
                    peer_device_id: Some("dev-1".into()),
                    peer_device_name: Some("MacBook".into()),
                    via: Some("direct".into()),
                })
                .unwrap(),
            ),
        };
        let credit = BusFrame {
            frame_type: BusFrameType::Credit,
            stream_id: 2,
            payload: Bytes::copy_from_slice(&encode_credit_payload(65_536)),
        };
        let end = BusFrame {
            frame_type: BusFrameType::End,
            stream_id: 2,
            payload: Bytes::new(),
        };

        let mut wire = Vec::new();
        for f in [&open, &credit, &end] {
            wire.extend_from_slice(&encode_bus_frame(f).unwrap());
        }
        assert_eq!(&wire[0..4], &[0x4B, 0x53, 1, 0x01]);

        let mut dec = BusFrameDecoder::new();
        let mut out = Vec::new();
        for c in wire.chunks(5) {
            out.extend(dec.push(c).unwrap());
        }
        assert_eq!(out, vec![open, credit, end]);
        assert_eq!(decode_credit_payload(&out[1].payload), Some(65_536));
        assert_eq!(decode_open_payload(&out[0].payload).unwrap().viewer_id(), Some("v1"));
    }

    #[test]
    fn decodes_32_byte_hex_token() {
        let hex = "00112233445566778899aabbccddeeff0123456789abcdefFEDCBA9876543210";
        let raw = decode_hex_token_32(hex).unwrap();
        assert_eq!(raw[0], 0x00);
        assert_eq!(raw[1], 0x11);
        assert_eq!(raw[15], 0xFF);
        assert_eq!(raw[31], 0x10);
        assert!(decode_hex_token_32("short").is_err());
        assert!(decode_hex_token_32(&"zz".repeat(32)).is_err());
    }
}
