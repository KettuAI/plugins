//! Async local `0600` Stream Bus client (Unix Domain Socket on Unix, Named Pipe on Windows)
//! with 32-byte token authentication, 256 KiB chunking, and strict per-stream `CREDIT` windows.

use crate::bus_frame::{
    decode_credit_payload, decode_hex_token_32, decode_open_payload, encode_ack_payload,
    encode_bus_frame, encode_credit_payload, encode_error_payload, AckPayload, BusFrame,
    BusFrameDecoder, BusFrameType, BusProtocolError, OpenPayload, PortError,
    DEFAULT_STREAM_WINDOW_BYTES, MAX_BUS_FRAME_PAYLOAD_BYTES,
};
use std::collections::HashMap;
use std::fmt;
use std::io;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{mpsc, Notify};

/// Inbound events delivered from the Stream Bus socket to the plugin engine.
#[derive(Debug)]
pub enum BusEvent {
    Open {
        stream_id: u32,
        payload: OpenPayload,
    },
    Data {
        stream_id: u32,
        data: Vec<u8>,
    },
    End {
        stream_id: u32,
    },
    Cancel {
        stream_id: u32,
        reason: Option<String>,
    },
    Disconnected {
        reason: String,
    },
}

#[derive(Debug)]
pub enum StreamSendError {
    StreamClosed,
    TransportClosed,
    CreditTimeout,
    Protocol(BusProtocolError),
}

impl fmt::Display for StreamSendError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::StreamClosed => write!(f, "stream is closed"),
            Self::TransportClosed => write!(f, "stream bus transport disconnected"),
            Self::CreditTimeout => write!(f, "timed out waiting for peer stream credit"),
            Self::Protocol(err) => write!(f, "protocol error: {err}"),
        }
    }
}

impl std::error::Error for StreamSendError {}

struct StreamFlowState {
    send_credit: u32,
    recv_window: u32,
    recv_consumed_unreported: u32,
    closed: bool,
    credit_notify: Arc<Notify>,
}

/// Cloneable handle for sending frames and managing flow control on an active Stream Bus connection.
#[derive(Clone)]
pub struct StreamBusHandle {
    tx: mpsc::Sender<BusFrame>,
    streams: Arc<Mutex<HashMap<u32, StreamFlowState>>>,
}

impl StreamBusHandle {
    /// Registers an accepted inbound stream and sends `ACK { ok: true, initWindow }`.
    pub async fn accept_stream(
        &self,
        stream_id: u32,
        peer_init_window: u32,
        local_recv_window: u32,
    ) -> Result<(), StreamSendError> {
        {
            let mut map = self.streams.lock().unwrap_or_else(|e| e.into_inner());
            map.insert(
                stream_id,
                StreamFlowState {
                    send_credit: peer_init_window,
                    recv_window: local_recv_window,
                    recv_consumed_unreported: 0,
                    closed: false,
                    credit_notify: Arc::new(Notify::new()),
                },
            );
        }
        let payload = encode_ack_payload(&AckPayload::ok(local_recv_window))
            .map_err(StreamSendError::Protocol)?;
        self.tx
            .send(BusFrame {
                frame_type: BusFrameType::Ack,
                stream_id,
                payload,
            })
            .await
            .map_err(|_| StreamSendError::TransportClosed)
    }

    /// Rejects an inbound `OPEN` with `ACK { ok: false, error }`.
    pub async fn reject_stream(
        &self,
        stream_id: u32,
        code: &str,
        message: &str,
    ) -> Result<(), StreamSendError> {
        let payload = encode_ack_payload(&AckPayload::reject(code, message))
            .map_err(StreamSendError::Protocol)?;
        self.tx
            .send(BusFrame {
                frame_type: BusFrameType::Ack,
                stream_id,
                payload,
            })
            .await
            .map_err(|_| StreamSendError::TransportClosed)
    }

    /// Returns the remaining send credit (in bytes) currently available on `stream_id`.
    pub fn available_send_credit(&self, stream_id: u32) -> Option<u32> {
        let map = self.streams.lock().unwrap_or_else(|e| e.into_inner());
        map.get(&stream_id)
            .filter(|s| !s.closed)
            .map(|s| s.send_credit)
    }

    /// Sends an arbitrary byte payload on `stream_id`, splitting into `<= 256 KiB` `DATA` frames
    /// and strictly honoring the peer's `CREDIT` window at every chunk boundary.
    pub async fn send_data(
        &self,
        stream_id: u32,
        data: &[u8],
        chunk_wait_timeout: Duration,
    ) -> Result<(), StreamSendError> {
        if data.is_empty() {
            return Ok(());
        }
        let mut offset = 0usize;
        while offset < data.len() {
            let remaining = data.len() - offset;
            let chunk_len = loop {
                let notify = {
                    let mut map = self.streams.lock().unwrap_or_else(|e| e.into_inner());
                    let state = map
                        .get_mut(&stream_id)
                        .ok_or(StreamSendError::StreamClosed)?;
                    if state.closed {
                        return Err(StreamSendError::StreamClosed);
                    }
                    if state.send_credit > 0 {
                        let take = remaining
                            .min(MAX_BUS_FRAME_PAYLOAD_BYTES)
                            .min(state.send_credit as usize);
                        state.send_credit -= take as u32;
                        break take;
                    }
                    Arc::clone(&state.credit_notify)
                };

                tokio::time::timeout(chunk_wait_timeout, notify.notified())
                    .await
                    .map_err(|_| StreamSendError::CreditTimeout)?;
            };

            let slice = data[offset..offset + chunk_len].to_vec();
            self.tx
                .send(BusFrame {
                    frame_type: BusFrameType::Data,
                    stream_id,
                    payload: slice,
                })
                .await
                .map_err(|_| StreamSendError::TransportClosed)?;
            offset += chunk_len;
        }
        Ok(())
    }

    /// Reports consumed inbound `DATA` bytes and emits a 4-byte BE `CREDIT` frame once the
    /// refill threshold (`25%` of `recv_window`, or `>= 16 KiB`) is reached.
    pub async fn report_consumed(&self, stream_id: u32, bytes: u32) -> Result<(), StreamSendError> {
        if bytes == 0 {
            return Ok(());
        }
        let grant = {
            let mut map = self.streams.lock().unwrap_or_else(|e| e.into_inner());
            let Some(state) = map.get_mut(&stream_id) else {
                return Ok(());
            };
            if state.closed {
                return Ok(());
            }
            state.recv_consumed_unreported = state.recv_consumed_unreported.saturating_add(bytes);
            let threshold = (state.recv_window / 4).clamp(1, 16 * 1024);
            if state.recv_consumed_unreported >= threshold {
                let grant = state.recv_consumed_unreported.min(state.recv_window);
                state.recv_consumed_unreported -= grant;
                Some(grant)
            } else {
                None
            }
        };

        if let Some(add_bytes) = grant {
            self.tx
                .send(BusFrame {
                    frame_type: BusFrameType::Credit,
                    stream_id,
                    payload: encode_credit_payload(add_bytes).to_vec(),
                })
                .await
                .map_err(|_| StreamSendError::TransportClosed)?;
        }
        Ok(())
    }

    /// Sends a clean `END` frame (empty payload) and marks the stream closed locally.
    pub async fn end_stream(&self, stream_id: u32) -> Result<(), StreamSendError> {
        self.mark_closed(stream_id);
        self.tx
            .send(BusFrame {
                frame_type: BusFrameType::End,
                stream_id,
                payload: Vec::new(),
            })
            .await
            .map_err(|_| StreamSendError::TransportClosed)
    }

    /// Sends a `CANCEL` frame with optional `PortError` and removes the stream.
    pub async fn cancel_stream(
        &self,
        stream_id: u32,
        error: Option<PortError>,
    ) -> Result<(), StreamSendError> {
        self.mark_closed(stream_id);
        let payload = encode_error_payload(error.as_ref()).map_err(StreamSendError::Protocol)?;
        self.tx
            .send(BusFrame {
                frame_type: BusFrameType::Cancel,
                stream_id,
                payload,
            })
            .await
            .map_err(|_| StreamSendError::TransportClosed)
    }

    /// Marks a stream closed and wakes any writer awaiting credit.
    pub fn mark_closed(&self, stream_id: u32) {
        let mut map = self.streams.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(state) = map.remove(&stream_id) {
            state.credit_notify.notify_waiters();
        }
    }

    /// Marks all streams closed (called on disconnect or `rd.disconnectAll`).
    pub fn close_all_streams(&self) {
        let mut map = self.streams.lock().unwrap_or_else(|e| e.into_inner());
        for (_, state) in map.drain() {
            state.credit_notify.notify_waiters();
        }
    }
}

/// Active local Stream Bus client connection owning its event receiver and send handle.
pub struct StreamBusClient {
    pub handle: StreamBusHandle,
    pub events: mpsc::Receiver<BusEvent>,
}

impl StreamBusClient {
    /// Connects to the host's `0600` Unix Domain Socket (Unix) or Named Pipe (Windows),
    /// sends the raw 32-byte session authentication token, and starts async read/write pumps.
    pub async fn connect(socket_path: &str, token_hex: &str) -> io::Result<Self> {
        let token = decode_hex_token_32(token_hex)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e.to_string()))?;

        #[cfg(unix)]
        {
            let mut stream = tokio::net::UnixStream::connect(socket_path).await?;
            stream.write_all(&token).await?;
            stream.flush().await?;
            Ok(Self::from_async_stream(stream))
        }

        #[cfg(windows)]
        {
            use tokio::net::windows::named_pipe::ClientOptions;
            const ERROR_PIPE_BUSY: i32 = 231;
            let mut attempts = 0u32;
            let mut pipe = loop {
                match ClientOptions::new().open(socket_path) {
                    Ok(client) => break client,
                    Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) && attempts < 20 => {
                        attempts += 1;
                        tokio::time::sleep(Duration::from_millis(25)).await;
                    }
                    Err(e) => return Err(e),
                }
            };
            pipe.write_all(&token).await?;
            pipe.flush().await?;
            Ok(Self::from_async_stream(pipe))
        }
    }

    /// Constructs a `StreamBusClient` over any `AsyncRead + AsyncWrite` stream (used internally and in tests).
    pub fn from_async_stream<S>(stream: S) -> Self
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let (mut reader, mut writer) = tokio::io::split(stream);
        let (write_tx, mut write_rx) = mpsc::channel::<BusFrame>(512);
        let (event_tx, event_rx) = mpsc::channel::<BusEvent>(512);
        let streams: Arc<Mutex<HashMap<u32, StreamFlowState>>> =
            Arc::new(Mutex::new(HashMap::new()));

        let streams_for_writer = Arc::clone(&streams);
        tokio::spawn(async move {
            while let Some(frame) = write_rx.recv().await {
                match encode_bus_frame(&frame) {
                    Ok(encoded) => {
                        if writer.write_all(&encoded).await.is_err() {
                            break;
                        }
                    }
                    Err(err) => {
                        eprintln!("[kettu-remote-desktop] refusing to encode invalid bus frame: {err}");
                    }
                }
            }
            let _ = writer.shutdown().await;
            let mut map = streams_for_writer.lock().unwrap_or_else(|e| e.into_inner());
            for (_, st) in map.drain() {
                st.credit_notify.notify_waiters();
            }
        });

        let streams_for_reader = Arc::clone(&streams);
        tokio::spawn(async move {
            let mut decoder = BusFrameDecoder::new();
            let mut buf = vec![0u8; 64 * 1024];
            let disconnect_reason = loop {
                match reader.read(&mut buf).await {
                    Ok(0) => break "stream bus EOF".to_string(),
                    Ok(n) => match decoder.push(&buf[..n]) {
                        Ok(frames) => {
                            for frame in frames {
                                if !dispatch_inbound_frame(frame, &streams_for_reader, &event_tx).await {
                                    break;
                                }
                            }
                        }
                        Err(err) => break format!("stream bus protocol error: {err}"),
                    },
                    Err(err) => break format!("stream bus read error: {err}"),
                }
            };

            {
                let mut map = streams_for_reader.lock().unwrap_or_else(|e| e.into_inner());
                for (_, st) in map.drain() {
                    st.credit_notify.notify_waiters();
                }
            }
            let _ = event_tx
                .send(BusEvent::Disconnected {
                    reason: disconnect_reason,
                })
                .await;
        });

        Self {
            handle: StreamBusHandle {
                tx: write_tx,
                streams,
            },
            events: event_rx,
        }
    }
}

async fn dispatch_inbound_frame(
    frame: BusFrame,
    streams: &Arc<Mutex<HashMap<u32, StreamFlowState>>>,
    event_tx: &mpsc::Sender<BusEvent>,
) -> bool {
    match frame.frame_type {
        BusFrameType::Open => match decode_open_payload(&frame.payload) {
            Ok(mut payload) => {
                if payload.init_window.is_none() {
                    payload.init_window = Some(DEFAULT_STREAM_WINDOW_BYTES);
                }
                event_tx
                    .send(BusEvent::Open {
                        stream_id: frame.stream_id,
                        payload,
                    })
                    .await
                    .is_ok()
            }
            Err(err) => {
                eprintln!("[kettu-remote-desktop] malformed OPEN payload on stream {}: {err}", frame.stream_id);
                true
            }
        },
        BusFrameType::Data => event_tx
            .send(BusEvent::Data {
                stream_id: frame.stream_id,
                data: frame.payload,
            })
            .await
            .is_ok(),
        BusFrameType::Credit => {
            if let Some(add_bytes) = decode_credit_payload(&frame.payload) {
                let mut map = streams.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(state) = map.get_mut(&frame.stream_id) {
                    if !state.closed {
                        state.send_credit = state.send_credit.saturating_add(add_bytes);
                        state.credit_notify.notify_waiters();
                    }
                }
            }
            true
        }
        BusFrameType::End => {
            {
                let mut map = streams.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(state) = map.remove(&frame.stream_id) {
                    state.credit_notify.notify_waiters();
                }
            }
            event_tx
                .send(BusEvent::End {
                    stream_id: frame.stream_id,
                })
                .await
                .is_ok()
        }
        BusFrameType::Cancel | BusFrameType::Error => {
            {
                let mut map = streams.lock().unwrap_or_else(|e| e.into_inner());
                if frame.stream_id == 0 {
                    for (_, state) in map.drain() {
                        state.credit_notify.notify_waiters();
                    }
                } else if let Some(state) = map.remove(&frame.stream_id) {
                    state.credit_notify.notify_waiters();
                }
            }
            let reason = if frame.payload.is_empty() {
                None
            } else {
                String::from_utf8(frame.payload).ok()
            };
            event_tx
                .send(BusEvent::Cancel {
                    stream_id: frame.stream_id,
                    reason,
                })
                .await
                .is_ok()
        }
        BusFrameType::Ack => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bus_frame::{encode_open_payload, BusFrameDecoder};
    use std::collections::BTreeMap;

    #[tokio::test]
    async fn enforces_credit_window_and_splits_payloads_over_256kib() {
        let (client_io, mut server_io) = tokio::io::duplex(1024 * 1024);
        let mut client = StreamBusClient::from_async_stream(client_io);

        // Host opens stream 2 with a small 64 KiB initial window.
        let open_frame = BusFrame {
            frame_type: BusFrameType::Open,
            stream_id: 2,
            payload: encode_open_payload(&OpenPayload {
                host_id: None,
                plugin_id: None,
                channel: "rd/video".into(),
                init_window: Some(64 * 1024),
                meta: Some(BTreeMap::new()),
                peer_device_id: None,
                peer_device_name: None,
                via: None,
            })
            .unwrap(),
        };
        server_io
            .write_all(&encode_bus_frame(&open_frame).unwrap())
            .await
            .unwrap();

        let ev = client.events.recv().await.unwrap();
        let (sid, init_win) = match ev {
            BusEvent::Open { stream_id, payload } => (stream_id, payload.init_window.unwrap()),
            other => panic!("expected Open, got {other:?}"),
        };
        assert_eq!(sid, 2);
        assert_eq!(init_win, 64 * 1024);

        client
            .handle
            .accept_stream(sid, init_win, 256 * 1024)
            .await
            .unwrap();

        // Send a 300 KiB payload (> 256 KiB and > 64 KiB initial window).
        let big_payload: Vec<u8> = (0..(300 * 1024)).map(|i| (i % 251) as u8).collect();
        let handle = client.handle.clone();
        let payload_clone = big_payload.clone();
        let send_task = tokio::spawn(async move {
            handle
                .send_data(sid, &payload_clone, Duration::from_secs(3))
                .await
                .unwrap();
        });

        let mut dec = BusFrameDecoder::new();
        let mut received = Vec::new();
        let mut saw_ack = false;
        let mut data_chunks = 0usize;
        let mut read_buf = vec![0u8; 64 * 1024];

        while received.len() < big_payload.len() {
            let n = server_io.read(&mut read_buf).await.unwrap();
            assert!(n > 0);
            for frame in dec.push(&read_buf[..n]).unwrap() {
                match frame.frame_type {
                    BusFrameType::Ack => {
                        saw_ack = true;
                    }
                    BusFrameType::Data => {
                        assert!(frame.payload.len() <= MAX_BUS_FRAME_PAYLOAD_BYTES);
                        assert!(frame.payload.len() <= 64 * 1024);
                        data_chunks += 1;
                        received.extend_from_slice(&frame.payload);
                        // Grant credit back after reading each chunk.
                        let credit = BusFrame {
                            frame_type: BusFrameType::Credit,
                            stream_id: sid,
                            payload: encode_credit_payload(frame.payload.len() as u32).to_vec(),
                        };
                        server_io
                            .write_all(&encode_bus_frame(&credit).unwrap())
                            .await
                            .unwrap();
                    }
                    other => panic!("unexpected frame {other:?}"),
                }
            }
        }

        send_task.await.unwrap();
        assert!(saw_ack);
        assert!(data_chunks >= 5); // 300 KiB / 64 KiB = 5 chunks
        assert_eq!(received, big_payload);
    }
}
