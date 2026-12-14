//! Stdio JSON-line control messages exchanged between Kettu host and the Tier 3 plugin.

use crate::control::{DisplayInfo, PermissionsState};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Official Tier 3 plugin identifier.
pub const PLUGIN_ID: &str = "sh.kettu.remote-desktop";

/// Local stdio IPC protocol version supported by this binary.
pub const PLUGIN_PROTOCOL_VERSION: u32 = 4;

/// Semantic version compiled from workspace `Cargo.toml`.
pub const PLUGIN_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Local Stream Bus connection details passed inside `kettu.handshake`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamBusHandshake {
    pub socket_path: String,
    pub token_hex: String,
    pub protocol_version: u32,
}

/// OS permission requested by the host via `rd.requestPermission`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionKind {
    ScreenRecording,
    Accessibility,
}

/// Messages sent from the Kettu Host on `stdin` (one JSON object per line).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum HostStdioMessage {
    #[serde(rename = "kettu.handshake", rename_all = "camelCase")]
    KettuHandshake {
        protocol_version: u32,
        plugin_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stream_bus: Option<StreamBusHandshake>,
    },
    #[serde(rename = "rd.probe")]
    RdProbe { id: Value },
    #[serde(rename = "rd.requestPermission")]
    RdRequestPermission { id: Value, permission: PermissionKind },
    #[serde(rename = "rd.disconnectAll")]
    RdDisconnectAll,
    #[serde(rename = "quit")]
    Quit,
}

/// Messages emitted by the plugin on `stdout` (one JSON object per line).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum PluginStdioMessage {
    #[serde(rename = "rd.ready", rename_all = "camelCase")]
    RdReady {
        version: String,
        platform: String,
        hardware_encoder: bool,
        permissions: PermissionsState,
        displays: Vec<DisplayInfo>,
    },
    #[serde(rename = "rd.state", rename_all = "camelCase")]
    RdState {
        permissions: PermissionsState,
        displays: Vec<DisplayInfo>,
        hardware_encoder: bool,
    },
    #[serde(rename = "rd.probe.result", rename_all = "camelCase")]
    RdProbeResult {
        id: Value,
        permissions: PermissionsState,
        displays: Vec<DisplayInfo>,
        hardware_encoder: bool,
    },
    #[serde(rename = "rd.requestPermission.result", rename_all = "camelCase")]
    RdRequestPermissionResult {
        id: Value,
        ok: bool,
        permissions: PermissionsState,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_kettu_handshake_and_requests() {
        let raw = r#"{"type":"kettu.handshake","protocolVersion":4,"pluginId":"sh.kettu.remote-desktop","streamBus":{"socketPath":"/tmp/test.sock","tokenHex":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","protocolVersion":1}}"#;
        let msg: HostStdioMessage = serde_json::from_str(raw).expect("parse handshake");
        match msg {
            HostStdioMessage::KettuHandshake {
                protocol_version,
                plugin_id,
                stream_bus,
            } => {
                assert_eq!(protocol_version, 4);
                assert_eq!(plugin_id, PLUGIN_ID);
                let sb = stream_bus.expect("streamBus");
                assert_eq!(sb.socket_path, "/tmp/test.sock");
                assert_eq!(sb.protocol_version, 1);
            }
            _ => panic!("unexpected variant"),
        }

        let probe: HostStdioMessage =
            serde_json::from_str(r#"{"type":"rd.probe","id":1}"#).unwrap();
        assert_eq!(probe, HostStdioMessage::RdProbe { id: serde_json::json!(1) });

        let perm: HostStdioMessage =
            serde_json::from_str(r#"{"type":"rd.requestPermission","id":2,"permission":"screenRecording"}"#)
                .unwrap();
        assert_eq!(
            perm,
            HostStdioMessage::RdRequestPermission {
                id: serde_json::json!(2),
                permission: PermissionKind::ScreenRecording,
            }
        );

        let quit: HostStdioMessage = serde_json::from_str(r#"{"type":"quit"}"#).unwrap();
        assert_eq!(quit, HostStdioMessage::Quit);
    }

    #[test]
    fn serializes_ready_message_with_camel_case_fields() {
        let ready = PluginStdioMessage::RdReady {
            version: PLUGIN_VERSION.to_string(),
            platform: "darwin".to_string(),
            hardware_encoder: true,
            permissions: PermissionsState {
                screen_recording: true,
                accessibility: false,
            },
            displays: vec![],
        };
        let v = serde_json::to_value(&ready).unwrap();
        assert_eq!(v["type"], "rd.ready");
        assert_eq!(v["hardwareEncoder"], true);
        assert_eq!(v["permissions"]["screenRecording"], true);
        assert_eq!(v["permissions"]["accessibility"], false);
    }
}
