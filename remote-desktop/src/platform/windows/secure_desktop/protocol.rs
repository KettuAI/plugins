//! Length-prefixed binary wire protocol between user-mode `kettu-remote-desktop` and the
//! Session-N `SYSTEM` secure-desktop worker (relayed by the Session-0 service).
//!
//! Format of each wire packet:
//!   [0..4]   magic: b"KSD1"
//!   [4]      tag:   u8
//!   [5..9]   len:   u32 little-endian payload byte length
//!   [9..9+len] payload bytes
//!
//! Control messages use compact UTF-8 JSON payloads; video frames carry a 24-byte header
//! (`width: u32, height: u32, stride: u32, reserved: u32, timestamp_us: u64`) followed directly
//! by raw BGRA pixels (zero base64/JSON overhead).

use rd_protocol::{CursorShape, RemoteDesktopInputEvent};
use serde::{Deserialize, Serialize};

pub const MAGIC: [u8; 4] = *b"KSD1";
pub const HEADER_LEN: usize = 9;
/// Upper bound per wire message (~36 MiB, enough for a 4K BGRA frame + header).
pub const MAX_PAYLOAD_LEN: usize = 36 * 1024 * 1024;
pub const FRAME_META_LEN: usize = 24;

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PacketTag {
    ClientControl = 1,
    WorkerControl = 2,
    WorkerFrame = 3,
}

impl PacketTag {
    fn from_u8(v: u8) -> Result<Self, String> {
        match v {
            1 => Ok(Self::ClientControl),
            2 => Ok(Self::WorkerControl),
            3 => Ok(Self::WorkerFrame),
            other => Err(format!("unknown secure-desktop packet tag: {other}")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ClientMsg {
    StartCapture {
        display_id: u32,
        width: u32,
        height: u32,
        fps: u32,
    },
    Reconfigure {
        display_id: u32,
        width: u32,
        height: u32,
        fps: u32,
    },
    InjectInput {
        display_id: u32,
        event: RemoteDesktopInputEvent,
        map_primary_modifier: bool,
    },
    ReleaseAllInputs,
    SendSas,
    Stop,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WorkerControlMsg {
    Hello {
        desktop_name: String,
        session_id: u32,
    },
    Cursor {
        x: f64,
        y: f64,
        visible: bool,
        shape: CursorShape,
    },
    DesktopReturnedToDefault,
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkerFrameMsg {
    pub width: u32,
    pub height: u32,
    pub stride: u32,
    pub timestamp_us: u64,
    pub bgra: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum WorkerMsg {
    Control(WorkerControlMsg),
    Frame(WorkerFrameMsg),
}

pub fn encode_header(tag: PacketTag, payload_len: usize) -> Result<[u8; HEADER_LEN], String> {
    if payload_len > MAX_PAYLOAD_LEN {
        return Err(format!(
            "secure-desktop packet payload too large: {payload_len} > {MAX_PAYLOAD_LEN}"
        ));
    }
    let mut header = [0u8; HEADER_LEN];
    header[0..4].copy_from_slice(&MAGIC);
    header[4] = tag as u8;
    header[5..9].copy_from_slice(&(payload_len as u32).to_le_bytes());
    Ok(header)
}

pub fn decode_header(header: &[u8; HEADER_LEN]) -> Result<(PacketTag, usize), String> {
    if header[0..4] != MAGIC {
        return Err("invalid secure-desktop packet magic".into());
    }
    let tag = PacketTag::from_u8(header[4])?;
    let len = u32::from_le_bytes([header[5], header[6], header[7], header[8]]) as usize;
    if len > MAX_PAYLOAD_LEN {
        return Err(format!(
            "secure-desktop packet payload exceeds max: {len} > {MAX_PAYLOAD_LEN}"
        ));
    }
    Ok((tag, len))
}

pub fn encode_client_msg(msg: &ClientMsg) -> Result<Vec<u8>, String> {
    let body = serde_json::to_vec(msg).map_err(|e| format!("encode ClientMsg: {e}"))?;
    let header = encode_header(PacketTag::ClientControl, body.len())?;
    let mut out = Vec::with_capacity(HEADER_LEN + body.len());
    out.extend_from_slice(&header);
    out.extend_from_slice(&body);
    Ok(out)
}

pub fn decode_client_payload(tag: PacketTag, payload: &[u8]) -> Result<ClientMsg, String> {
    if tag != PacketTag::ClientControl {
        return Err(format!("expected ClientControl tag, got {tag:?}"));
    }
    serde_json::from_slice(payload).map_err(|e| format!("decode ClientMsg: {e}"))
}

pub fn encode_worker_control(msg: &WorkerControlMsg) -> Result<Vec<u8>, String> {
    let body = serde_json::to_vec(msg).map_err(|e| format!("encode WorkerControlMsg: {e}"))?;
    let header = encode_header(PacketTag::WorkerControl, body.len())?;
    let mut out = Vec::with_capacity(HEADER_LEN + body.len());
    out.extend_from_slice(&header);
    out.extend_from_slice(&body);
    Ok(out)
}

pub fn encode_worker_frame(
    width: u32,
    height: u32,
    stride: u32,
    timestamp_us: u64,
    bgra: &[u8],
) -> Result<Vec<u8>, String> {
    let min_bytes = (stride as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| "frame dimensions overflow".to_string())?;
    if width == 0 || height == 0 || (stride as usize) < (width as usize).saturating_mul(4) {
        return Err(format!(
            "invalid frame geometry: {width}x{height} stride={stride}"
        ));
    }
    if bgra.len() < min_bytes {
        return Err(format!(
            "frame pixel buffer too short: {} < {min_bytes}",
            bgra.len()
        ));
    }
    let payload_len = FRAME_META_LEN
        .checked_add(min_bytes)
        .ok_or_else(|| "frame payload overflow".to_string())?;
    let header = encode_header(PacketTag::WorkerFrame, payload_len)?;
    let mut out = Vec::with_capacity(HEADER_LEN + payload_len);
    out.extend_from_slice(&header);
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    out.extend_from_slice(&stride.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&timestamp_us.to_le_bytes());
    out.extend_from_slice(&bgra[..min_bytes]);
    Ok(out)
}

pub fn decode_worker_payload(tag: PacketTag, payload: Vec<u8>) -> Result<WorkerMsg, String> {
    match tag {
        PacketTag::WorkerControl => {
            let msg: WorkerControlMsg = serde_json::from_slice(&payload)
                .map_err(|e| format!("decode WorkerControlMsg: {e}"))?;
            Ok(WorkerMsg::Control(msg))
        }
        PacketTag::WorkerFrame => {
            if payload.len() < FRAME_META_LEN {
                return Err(format!(
                    "worker frame payload too short: {} < {FRAME_META_LEN}",
                    payload.len()
                ));
            }
            let width = u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
            let height = u32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
            let stride = u32::from_le_bytes([payload[8], payload[9], payload[10], payload[11]]);
            let timestamp_us = u64::from_le_bytes([
                payload[16],
                payload[17],
                payload[18],
                payload[19],
                payload[20],
                payload[21],
                payload[22],
                payload[23],
            ]);
            let expected = (stride as usize)
                .checked_mul(height as usize)
                .ok_or_else(|| "decoded frame dimensions overflow".to_string())?;
            if width == 0
                || height == 0
                || (stride as usize) < (width as usize).saturating_mul(4)
                || payload.len() - FRAME_META_LEN != expected
            {
                return Err(format!(
                    "decoded frame geometry mismatch: {width}x{height} stride={stride} bytes={}",
                    payload.len() - FRAME_META_LEN
                ));
            }
            let bgra = payload[FRAME_META_LEN..].to_vec();
            Ok(WorkerMsg::Frame(WorkerFrameMsg {
                width,
                height,
                stride,
                timestamp_us,
                bgra,
            }))
        }
        PacketTag::ClientControl => Err("unexpected ClientControl tag from worker".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rd_protocol::{KeyAction, ModifierKey};

    #[test]
    fn client_msg_round_trip() {
        let msg = ClientMsg::InjectInput {
            display_id: 0,
            event: RemoteDesktopInputEvent::Key {
                code: "KeyA".into(),
                action: KeyAction::Down,
                modifiers: vec![ModifierKey::Shift],
            },
            map_primary_modifier: false,
        };
        let wire = encode_client_msg(&msg).unwrap();
        let header: [u8; HEADER_LEN] = wire[..HEADER_LEN].try_into().unwrap();
        let (tag, len) = decode_header(&header).unwrap();
        assert_eq!(tag, PacketTag::ClientControl);
        assert_eq!(len, wire.len() - HEADER_LEN);
        let decoded = decode_client_payload(tag, &wire[HEADER_LEN..]).unwrap();
        assert_eq!(decoded, msg);
    }

    #[test]
    fn worker_frame_round_trip_and_bounds() {
        let bgra = vec![0xABu8; 16 * 8 * 4];
        let wire = encode_worker_frame(16, 8, 64, 123_456, &bgra).unwrap();
        let header: [u8; HEADER_LEN] = wire[..HEADER_LEN].try_into().unwrap();
        let (tag, len) = decode_header(&header).unwrap();
        assert_eq!(tag, PacketTag::WorkerFrame);
        assert_eq!(len, wire.len() - HEADER_LEN);
        let msg = decode_worker_payload(tag, wire[HEADER_LEN..].to_vec()).unwrap();
        assert_eq!(
            msg,
            WorkerMsg::Frame(WorkerFrameMsg {
                width: 16,
                height: 8,
                stride: 64,
                timestamp_us: 123_456,
                bgra,
            })
        );
        assert!(encode_worker_frame(16, 8, 32, 0, &[0u8; 256]).is_err());
        assert!(encode_worker_frame(0, 8, 64, 0, &[]).is_err());
    }

    #[test]
    fn header_rejects_bad_magic_and_oversized_payload() {
        let bad = *b"XXXX\x01\x00\x00\x00\x00";
        assert!(decode_header(&bad).is_err());
        assert!(encode_header(PacketTag::WorkerFrame, MAX_PAYLOAD_LEN + 1).is_err());
    }
}
