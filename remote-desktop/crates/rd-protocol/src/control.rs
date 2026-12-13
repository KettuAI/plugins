//! `rd/control` bidirectional length-prefixed UTF-8 JSON protocol messages.

use serde::{Deserialize, Serialize};
use std::fmt;

/// 4-byte Big-Endian length header for `rd/control` JSON messages.
pub const CONTROL_HEADER_BYTES: usize = 4;

/// Maximum permitted `rd/control` UTF-8 JSON message payload size (64 KiB).
pub const MAX_CONTROL_MESSAGE_BYTES: usize = 64 * 1024;

/// Display geometry and metadata reported to the host and remote clients.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub id: u32,
    pub index: u8,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
    pub primary: bool,
}

/// OS capture and input permission status.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionsState {
    pub screen_recording: bool,
    pub accessibility: bool,
}

/// Remote viewer interaction mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionMode {
    Control,
    View,
}

/// Adaptive video quality tier.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QualityPreset {
    Auto,
    Smooth,
    Crisp,
    Native,
}

/// Negotiated video codec for a viewer session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VideoCodec {
    H264,
    Jpeg,
}

/// Pointer cursor semantic shape reported over `cursor.state`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CursorShape {
    Arrow,
    Ibeam,
    PointingHand,
    Crosshair,
    ResizeHorizontal,
    ResizeVertical,
}

/// Keyboard / mouse modifier keys.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModifierKey {
    Meta,
    Ctrl,
    Alt,
    Shift,
    /// Platform-neutral primary shortcut intent (Command on macOS, Control on Windows/Linux).
    Primary,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MouseButton {
    Left,
    Right,
    Middle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MouseButtonAction {
    Down,
    Up,
    Click,
    DoubleClick,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyAction {
    Down,
    Up,
    Press,
}

/// All 6 remote desktop input event variants.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RemoteDesktopInputEvent {
    #[serde(rename_all = "camelCase")]
    MouseMove { x: f64, y: f64 },
    #[serde(rename_all = "camelCase")]
    MouseMoveRel { dx: f64, dy: f64 },
    #[serde(rename_all = "camelCase")]
    MouseButton {
        button: MouseButton,
        action: MouseButtonAction,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        x: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        y: Option<f64>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        modifiers: Vec<ModifierKey>,
    },
    #[serde(rename_all = "camelCase")]
    Wheel {
        delta_x: f64,
        delta_y: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        x: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        y: Option<f64>,
    },
    #[serde(rename_all = "camelCase")]
    Key {
        code: String,
        action: KeyAction,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        modifiers: Vec<ModifierKey>,
    },
    #[serde(rename_all = "camelCase")]
    Text { text: String },
}

/// Runtime notice codes emitted by the plugin on `rd/control`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NoticeCode {
    UipiBlocked,
    PermissionLost,
    EncoderFallback,
}

fn default_mode() -> SessionMode {
    SessionMode::View
}

fn default_quality() -> QualityPreset {
    QualityPreset::Auto
}

fn default_codec() -> VideoCodec {
    VideoCodec::H264
}

fn default_map_primary() -> bool {
    true
}

/// Messages sent from the Kettu Host to the plugin over `rd/control`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum HostControlMessage {
    #[serde(rename = "session.start", rename_all = "camelCase")]
    SessionStart {
        viewer_id: String,
        #[serde(default = "default_mode")]
        mode: SessionMode,
        #[serde(default = "default_quality")]
        quality: QualityPreset,
        #[serde(default = "default_codec")]
        codec: VideoCodec,
        #[serde(default)]
        display_index: u8,
        #[serde(default = "default_map_primary")]
        map_primary_modifier: bool,
    },
    #[serde(rename = "session.setMode", rename_all = "camelCase")]
    SessionSetMode { mode: SessionMode },
    #[serde(rename = "session.setQuality", rename_all = "camelCase")]
    SessionSetQuality { quality: QualityPreset },
    #[serde(rename = "session.selectDisplay", rename_all = "camelCase")]
    SessionSelectDisplay { display_index: u8 },
    #[serde(rename = "session.setModifierMap", rename_all = "camelCase")]
    SessionSetModifierMap { map_primary_modifier: bool },
    #[serde(rename = "video.pause", rename_all = "camelCase")]
    VideoPause { paused: bool },
    #[serde(rename = "video.requestKeyframe")]
    VideoRequestKeyframe,
    #[serde(rename = "video.ack", rename_all = "camelCase")]
    VideoAck {
        seq: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        decode_ms: Option<f64>,
    },
    #[serde(rename = "input", rename_all = "camelCase")]
    Input { event: RemoteDesktopInputEvent },
}

/// Messages sent from the plugin to the Kettu Host over `rd/control`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum PluginControlMessage {
    #[serde(rename = "session.ready", rename_all = "camelCase")]
    SessionReady {
        viewer_id: String,
        displays: Vec<DisplayInfo>,
        active_display_index: u8,
        codec: VideoCodec,
        hardware: bool,
        width: u32,
        height: u32,
    },
    #[serde(rename = "displays.changed", rename_all = "camelCase")]
    DisplaysChanged {
        displays: Vec<DisplayInfo>,
        active_display_index: u8,
    },
    #[serde(rename = "cursor.state", rename_all = "camelCase")]
    CursorState {
        x: f64,
        y: f64,
        visible: bool,
        shape: CursorShape,
    },
    #[serde(rename = "notice", rename_all = "camelCase")]
    Notice { code: NoticeCode, message: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlDecodeError {
    EmptyMessage,
    MessageTooLarge(usize),
    InvalidJson(String),
}

impl fmt::Display for ControlDecodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyMessage => write!(f, "control message body cannot be empty"),
            Self::MessageTooLarge(n) => {
                write!(f, "control message length {n} exceeds limit {MAX_CONTROL_MESSAGE_BYTES}")
            }
            Self::InvalidJson(msg) => write!(f, "invalid control JSON message: {msg}"),
        }
    }
}

impl std::error::Error for ControlDecodeError {}

/// Serializes any `rd/control` message with a 4-byte Big-Endian UTF-8 byte length prefix.
pub fn encode_control_message<T: Serialize>(msg: &T) -> Result<Vec<u8>, ControlDecodeError> {
    let body = serde_json::to_vec(msg)
        .map_err(|e| ControlDecodeError::InvalidJson(e.to_string()))?;
    if body.is_empty() {
        return Err(ControlDecodeError::EmptyMessage);
    }
    if body.len() > MAX_CONTROL_MESSAGE_BYTES {
        return Err(ControlDecodeError::MessageTooLarge(body.len()));
    }
    let mut out = Vec::with_capacity(CONTROL_HEADER_BYTES + body.len());
    out.extend_from_slice(&(body.len() as u32).to_be_bytes());
    out.extend_from_slice(&body);
    Ok(out)
}

/// Incremental streaming decoder for 4-byte BE length-prefixed UTF-8 JSON messages on `rd/control`.
#[derive(Debug, Default)]
pub struct ControlMessageDecoder {
    buf: Vec<u8>,
}

impl ControlMessageDecoder {
    pub fn new() -> Self {
        Self { buf: Vec::new() }
    }

    pub fn push<T: for<'de> Deserialize<'de>>(
        &mut self,
        chunk: &[u8],
    ) -> Result<Vec<T>, ControlDecodeError> {
        if !chunk.is_empty() {
            self.buf.extend_from_slice(chunk);
        }
        let mut messages = Vec::new();
        let mut offset = 0usize;
        while self.buf.len() - offset >= CONTROL_HEADER_BYTES {
            let len = u32::from_be_bytes([
                self.buf[offset],
                self.buf[offset + 1],
                self.buf[offset + 2],
                self.buf[offset + 3],
            ]) as usize;
            if len == 0 {
                return Err(ControlDecodeError::EmptyMessage);
            }
            if len > MAX_CONTROL_MESSAGE_BYTES {
                return Err(ControlDecodeError::MessageTooLarge(len));
            }
            let total = CONTROL_HEADER_BYTES + len;
            if self.buf.len() - offset < total {
                break;
            }
            let slice = &self.buf[offset + CONTROL_HEADER_BYTES..offset + total];
            let msg: T = serde_json::from_slice(slice)
                .map_err(|e| ControlDecodeError::InvalidJson(e.to_string()))?;
            messages.push(msg);
            offset += total;
        }
        if offset > 0 {
            self.buf.drain(..offset);
        }
        Ok(messages)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_all_host_and_plugin_control_messages() {
        let host_msgs = vec![
            HostControlMessage::SessionStart {
                viewer_id: "viewer-1".into(),
                mode: SessionMode::Control,
                quality: QualityPreset::Auto,
                codec: VideoCodec::H264,
                display_index: 0,
                map_primary_modifier: true,
            },
            HostControlMessage::SessionSetMode { mode: SessionMode::View },
            HostControlMessage::SessionSetQuality { quality: QualityPreset::Crisp },
            HostControlMessage::SessionSelectDisplay { display_index: 1 },
            HostControlMessage::SessionSetModifierMap { map_primary_modifier: false },
            HostControlMessage::VideoPause { paused: true },
            HostControlMessage::VideoRequestKeyframe,
            HostControlMessage::VideoAck { seq: 42, decode_ms: Some(5.1) },
            HostControlMessage::Input {
                event: RemoteDesktopInputEvent::MouseMove { x: 0.5, y: 0.25 },
            },
            HostControlMessage::Input {
                event: RemoteDesktopInputEvent::MouseMoveRel { dx: 14.0, dy: -6.5 },
            },
            HostControlMessage::Input {
                event: RemoteDesktopInputEvent::MouseButton {
                    button: MouseButton::Left,
                    action: MouseButtonAction::DoubleClick,
                    x: Some(0.5),
                    y: Some(0.5),
                    modifiers: vec![ModifierKey::Meta, ModifierKey::Shift],
                },
            },
            HostControlMessage::Input {
                event: RemoteDesktopInputEvent::Wheel {
                    delta_x: 0.0,
                    delta_y: -40.0,
                    x: Some(0.3),
                    y: Some(0.7),
                },
            },
            HostControlMessage::Input {
                event: RemoteDesktopInputEvent::Key {
                    code: "KeyC".into(),
                    action: KeyAction::Press,
                    modifiers: vec![ModifierKey::Ctrl],
                },
            },
            HostControlMessage::Input {
                event: RemoteDesktopInputEvent::Text { text: "你好世界🚀".into() },
            },
        ];

        let mut wire = Vec::new();
        for msg in &host_msgs {
            wire.extend_from_slice(&encode_control_message(msg).expect("encode"));
        }

        let mut dec = ControlMessageDecoder::new();
        let mut decoded = Vec::new();
        for chunk in wire.chunks(13) {
            decoded.extend(dec.push::<HostControlMessage>(chunk).expect("decode"));
        }
        assert_eq!(decoded, host_msgs);

        let plugin_msgs = vec![
            PluginControlMessage::SessionReady {
                viewer_id: "viewer-1".into(),
                displays: vec![DisplayInfo {
                    id: 1,
                    index: 0,
                    name: "Built-in Retina Display".into(),
                    width: 2560,
                    height: 1440,
                    scale_factor: 2.0,
                    primary: true,
                }],
                active_display_index: 0,
                codec: VideoCodec::H264,
                hardware: true,
                width: 1920,
                height: 1080,
            },
            PluginControlMessage::DisplaysChanged {
                displays: vec![],
                active_display_index: 0,
            },
            PluginControlMessage::CursorState {
                x: 0.5,
                y: 0.5,
                visible: true,
                shape: CursorShape::PointingHand,
            },
            PluginControlMessage::Notice {
                code: NoticeCode::UipiBlocked,
                message: "Elevated window blocked input".into(),
            },
        ];

        for msg in &plugin_msgs {
            let encoded = encode_control_message(msg).unwrap();
            let mut d = ControlMessageDecoder::new();
            let out = d.push::<PluginControlMessage>(&encoded).unwrap();
            assert_eq!(out, vec![msg.clone()]);
        }
    }
}
