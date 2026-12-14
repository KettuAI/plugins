//! Local stdio JSON-line IPC and binary Stream Bus (`KS` v1) framing and transport.

pub mod bus_frame;
pub mod stdio;
pub mod transport;

pub use bus_frame::{
    decode_ack_payload, decode_credit_payload, decode_hex_token_32, decode_open_payload,
    encode_ack_payload, encode_bus_frame, encode_bus_header, encode_credit_payload,
    encode_error_payload, encode_open_payload, AckPayload, BusFrame, BusFrameDecoder, BusFrameType,
    BusProtocolError, OpenPayload, PortError, BUS_HEADER_BYTES, BUS_MAGIC, BUS_PROTOCOL_VERSION,
    DEFAULT_STREAM_WINDOW_BYTES, MAX_BUS_CONTROL_PAYLOAD_BYTES, MAX_BUS_FRAME_PAYLOAD_BYTES,
    MAX_STREAM_WINDOW_BYTES, PLUGIN_STREAM_TOKEN_BYTES,
};
pub use stdio::{read_stdio_lines, StdioWriter};
pub use transport::{BusEvent, StreamBusClient, StreamBusHandle, StreamSendError};
