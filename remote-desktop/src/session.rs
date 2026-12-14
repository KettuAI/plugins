//! Per-viewer session orchestrator pairing `rd/control` and `rd/video` Stream Bus channels,
//! enforcing read-only input gating, ABR backpressure (`inFlight <= 2`), static-screen idle
//! suspension, and immediate keyframe/unpause refresh.

use crate::encoder::{
    encode_jpeg_software, resize_bgra_if_needed, EncodedFrame, OpenH264Encoder, VideoEncoder,
};
use crate::platform::{CaptureEvent, CaptureStream, InputResult, PlatformBackend, RawBgraFrame};
use rd_abr::{compute_target_dimensions, AbrController, FrameDecision, FrameDelta, FrameDirtyDetector};
use rd_ipc::{BusEvent, OpenPayload, StreamBusHandle};
use rd_protocol::{
    encode_control_message, encode_video_packet, ControlMessageDecoder, DisplayInfo, FrameKind,
    HostControlMessage, NoticeCode, PluginControlMessage, QualityPreset, SessionMode, VideoCodec,
    VideoFrameHeader,
};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

const CONTROL_RECV_WINDOW: u32 = 262_144;
const VIDEO_RECV_WINDOW: u32 = 1_048_576;
const SEND_CHUNK_TIMEOUT: Duration = Duration::from_secs(5);
const NOTICE_RATE_LIMIT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone)]
struct StartParams {
    viewer_id: String,
    mode: SessionMode,
    quality: QualityPreset,
    codec: VideoCodec,
    display_index: u8,
    map_primary_modifier: bool,
}

#[derive(Debug)]
enum StreamRole {
    Control {
        viewer_key: String,
        decoder: ControlMessageDecoder,
    },
    Video {
        viewer_key: String,
    },
}

enum SessionCommand {
    Control(HostControlMessage),
    DisplaysChanged(Vec<DisplayInfo>),
    Stop,
}

struct RunningViewer {
    cmd_tx: mpsc::Sender<SessionCommand>,
    control_stream_id: u32,
    video_stream_id: u32,
}

struct PendingViewer {
    control_stream_id: Option<u32>,
    video_stream_id: Option<u32>,
    start_params: Option<StartParams>,
}

/// Coordinates all concurrent viewer sessions over a single authenticated Stream Bus connection.
pub struct SessionManager {
    backend: Arc<dyn PlatformBackend>,
    bus: StreamBusHandle,
    stream_roles: HashMap<u32, StreamRole>,
    pending: HashMap<String, PendingViewer>,
    running: HashMap<String, RunningViewer>,
    fallback_viewer_seq: u64,
}

impl SessionManager {
    pub fn new(backend: Arc<dyn PlatformBackend>, bus: StreamBusHandle) -> Self {
        Self {
            backend,
            bus,
            stream_roles: HashMap::new(),
            pending: HashMap::new(),
            running: HashMap::new(),
            fallback_viewer_seq: 0,
        }
    }

    /// Processes a single Stream Bus event (`OPEN`, `DATA`, `END`, `CANCEL`, `Disconnected`).
    pub async fn handle_bus_event(&mut self, event: BusEvent) {
        match event {
            BusEvent::Open { stream_id, payload } => {
                self.handle_open(stream_id, payload).await;
            }
            BusEvent::Data { stream_id, data } => {
                self.handle_data(stream_id, data).await;
            }
            BusEvent::End { stream_id } | BusEvent::Cancel { stream_id, .. } => {
                if stream_id == 0 {
                    self.disconnect_all().await;
                } else {
                    self.handle_stream_closed(stream_id).await;
                }
            }
            BusEvent::Disconnected { .. } => {
                self.disconnect_all().await;
            }
        }
    }

    /// Broadcasts updated display topology to all running viewer sessions.
    pub async fn notify_displays_changed(&self, displays: Vec<DisplayInfo>) {
        for viewer in self.running.values() {
            let _ = viewer
                .cmd_tx
                .send(SessionCommand::DisplaysChanged(displays.clone()))
                .await;
        }
    }

    /// Immediately stops all viewer capture streams and closes active Stream Bus streams.
    pub async fn disconnect_all(&mut self) {
        let running: Vec<(String, RunningViewer)> = self.running.drain().collect();
        for (_, viewer) in running {
            let _ = viewer.cmd_tx.send(SessionCommand::Stop).await;
            let _ = self.bus.end_stream(viewer.video_stream_id).await;
            let _ = self.bus.end_stream(viewer.control_stream_id).await;
        }
        let pending: Vec<(String, PendingViewer)> = self.pending.drain().collect();
        for (_, p) in pending {
            if let Some(sid) = p.video_stream_id {
                let _ = self.bus.end_stream(sid).await;
            }
            if let Some(sid) = p.control_stream_id {
                let _ = self.bus.end_stream(sid).await;
            }
        }
        self.stream_roles.clear();
    }

    async fn handle_open(&mut self, stream_id: u32, payload: OpenPayload) {
        let peer_window = payload.init_window.unwrap_or(524_288);
        let viewer_key = match payload.viewer_id() {
            Some(v) => v.to_string(),
            None => {
                self.fallback_viewer_seq += 1;
                format!("anon-{}", self.fallback_viewer_seq)
            }
        };

        match payload.channel.as_str() {
            "rd/control" => {
                if self
                    .bus
                    .accept_stream(stream_id, peer_window, CONTROL_RECV_WINDOW)
                    .await
                    .is_err()
                {
                    return;
                }
                self.stream_roles.insert(
                    stream_id,
                    StreamRole::Control {
                        viewer_key: viewer_key.clone(),
                        decoder: ControlMessageDecoder::new(),
                    },
                );
                let entry = self.pending.entry(viewer_key.clone()).or_insert(PendingViewer {
                    control_stream_id: None,
                    video_stream_id: None,
                    start_params: None,
                });
                entry.control_stream_id = Some(stream_id);
                self.try_launch_viewer(&viewer_key).await;
            }
            "rd/video" => {
                if self
                    .bus
                    .accept_stream(stream_id, peer_window, VIDEO_RECV_WINDOW)
                    .await
                    .is_err()
                {
                    return;
                }
                self.stream_roles.insert(
                    stream_id,
                    StreamRole::Video {
                        viewer_key: viewer_key.clone(),
                    },
                );
                let entry = self.pending.entry(viewer_key.clone()).or_insert(PendingViewer {
                    control_stream_id: None,
                    video_stream_id: None,
                    start_params: None,
                });
                entry.video_stream_id = Some(stream_id);
                self.try_launch_viewer(&viewer_key).await;
            }
            other => {
                let _ = self
                    .bus
                    .reject_stream(
                        stream_id,
                        "unknown_method",
                        &format!("Unsupported remote desktop channel: {other}"),
                    )
                    .await;
            }
        }
    }

    async fn handle_data(&mut self, stream_id: u32, data: Vec<u8>) {
        let byte_len = data.len() as u32;
        let _ = self.bus.report_consumed(stream_id, byte_len).await;

        let (viewer_key, messages) = match self.stream_roles.get_mut(&stream_id) {
            Some(StreamRole::Control {
                viewer_key,
                decoder,
            }) => match decoder.push::<HostControlMessage>(&data) {
                Ok(msgs) => (viewer_key.clone(), msgs),
                Err(err) => {
                    eprintln!("[kettu-remote-desktop] control decode error on stream {stream_id}: {err}");
                    let _ = self
                        .bus
                        .cancel_stream(
                            stream_id,
                            Some(rd_ipc::PortError::new("invalid_params", err.to_string())),
                        )
                        .await;
                    return;
                }
            },
            _ => return,
        };

        for msg in messages {
            self.dispatch_control_message(&viewer_key, stream_id, msg).await;
        }
    }

    async fn dispatch_control_message(
        &mut self,
        viewer_key: &str,
        control_stream_id: u32,
        msg: HostControlMessage,
    ) {
        if let HostControlMessage::SessionStart {
            viewer_id,
            mode,
            quality,
            codec,
            display_index,
            map_primary_modifier,
        } = msg
        {
            // If a viewer session with this key is already running, replace it cleanly.
            if let Some(prev) = self.running.remove(viewer_key) {
                let _ = prev.cmd_tx.send(SessionCommand::Stop).await;
            }
            let params = StartParams {
                viewer_id: viewer_id.clone(),
                mode,
                quality,
                codec,
                display_index,
                map_primary_modifier,
            };
            let entry = self.pending.entry(viewer_key.to_string()).or_insert(PendingViewer {
                control_stream_id: Some(control_stream_id),
                video_stream_id: None,
                start_params: None,
            });
            entry.control_stream_id = Some(control_stream_id);
            entry.start_params = Some(params);

            // If `OPEN rd/video` arrived under `viewer_id` while `rd/control` used an anonymous key, merge them.
            if entry.video_stream_id.is_none() && viewer_id != viewer_key {
                if let Some(mut other) = self.pending.remove(&viewer_id) {
                    if let Some(vsid) = other.video_stream_id.take() {
                        if let Some(entry_ref) = self.pending.get_mut(viewer_key) {
                            entry_ref.video_stream_id = Some(vsid);
                        }
                        if let Some(StreamRole::Video { viewer_key: vk }) =
                            self.stream_roles.get_mut(&vsid)
                        {
                            *vk = viewer_key.to_string();
                        }
                    }
                }
            }
            self.try_launch_viewer(viewer_key).await;
            return;
        }

        if let Some(running) = self.running.get(viewer_key) {
            let _ = running.cmd_tx.send(SessionCommand::Control(msg)).await;
        }
    }

    async fn try_launch_viewer(&mut self, viewer_key: &str) {
        let ready = self
            .pending
            .get(viewer_key)
            .map(|p| {
                p.control_stream_id.is_some()
                    && p.video_stream_id.is_some()
                    && p.start_params.is_some()
            })
            .unwrap_or(false);
        if !ready {
            return;
        }
        let Some(p) = self.pending.remove(viewer_key) else {
            return;
        };
        let control_stream_id = p.control_stream_id.unwrap();
        let video_stream_id = p.video_stream_id.unwrap();
        let start_params = p.start_params.unwrap();

        let (cmd_tx, cmd_rx) = mpsc::channel::<SessionCommand>(256);
        let backend = Arc::clone(&self.backend);
        let bus = self.bus.clone();

        tokio::spawn(async move {
            run_viewer_loop(backend, bus, control_stream_id, video_stream_id, start_params, cmd_rx)
                .await;
        });

        self.running.insert(
            viewer_key.to_string(),
            RunningViewer {
                cmd_tx,
                control_stream_id,
                video_stream_id,
            },
        );
    }

    async fn handle_stream_closed(&mut self, stream_id: u32) {
        self.bus.mark_closed(stream_id);
        let Some(role) = self.stream_roles.remove(&stream_id) else {
            return;
        };
        let viewer_key = match role {
            StreamRole::Control { viewer_key, .. } | StreamRole::Video { viewer_key } => viewer_key,
        };
        if let Some(running) = self.running.remove(&viewer_key) {
            let _ = running.cmd_tx.send(SessionCommand::Stop).await;
            let other_sid = if running.control_stream_id == stream_id {
                running.video_stream_id
            } else {
                running.control_stream_id
            };
            self.stream_roles.remove(&other_sid);
            let _ = self.bus.end_stream(other_sid).await;
        }
        self.pending.remove(&viewer_key);
    }
}

async fn send_control_msg(bus: &StreamBusHandle, stream_id: u32, msg: &PluginControlMessage) -> bool {
    let Ok(wire) = encode_control_message(msg) else {
        return false;
    };
    bus.send_data(stream_id, &wire, SEND_CHUNK_TIMEOUT)
        .await
        .is_ok()
}

struct ViewerPipeline {
    backend: Arc<dyn PlatformBackend>,
    bus: StreamBusHandle,
    control_stream_id: u32,
    video_stream_id: u32,
    mode: SessionMode,
    codec: VideoCodec,
    map_primary_modifier: bool,
    displays: Vec<DisplayInfo>,
    active_display_index: u8,
    target_w: u32,
    target_h: u32,
    abr: AbrController,
    dirty: FrameDirtyDetector,
    encoder: Option<Box<dyn VideoEncoder>>,
    last_sent_avcc: Option<Vec<u8>>,
    last_captured_frame: Option<RawBgraFrame>,
    capture_stream: Option<Box<dyn CaptureStream>>,
    last_uipi_notice: Option<Instant>,
    last_perm_notice: Option<Instant>,
}

impl ViewerPipeline {
    fn active_display(&self) -> DisplayInfo {
        self.displays
            .iter()
            .find(|d| d.index == self.active_display_index)
            .or_else(|| self.displays.first())
            .cloned()
            .unwrap_or(DisplayInfo {
                id: 1,
                index: 0,
                name: "Primary Display".into(),
                width: 1280,
                height: 720,
                scale_factor: 1.0,
                primary: true,
            })
    }

    async fn init_encoder(&mut self) -> bool {
        if self.codec == VideoCodec::Jpeg {
            self.encoder = None;
            self.last_sent_avcc = None;
            return false;
        }
        let fps = self.abr.target_fps();
        let bitrate = self.abr.target_bitrate_bps();
        if let Some(hw) = self
            .backend
            .create_h264_encoder(self.target_w, self.target_h, fps, bitrate)
        {
            let is_hw = hw.is_hardware();
            self.encoder = Some(hw);
            self.last_sent_avcc = None;
            return is_hw;
        }
        if self.backend.hardware_encoder_available() {
            let _ = send_control_msg(
                &self.bus,
                self.control_stream_id,
                &PluginControlMessage::Notice {
                    code: NoticeCode::EncoderFallback,
                    message: "Hardware H.264 encoder unavailable for this resolution; switched to OpenH264 software encoding.".into(),
                },
            )
            .await;
        }
        match OpenH264Encoder::new(self.target_w, self.target_h, fps, bitrate) {
            Ok(sw) => {
                self.encoder = Some(Box::new(sw));
                self.last_sent_avcc = None;
            }
            Err(err) => {
                eprintln!("[kettu-remote-desktop] OpenH264 init error: {err}; falling back to JPEG");
                self.codec = VideoCodec::Jpeg;
                self.encoder = None;
                let _ = send_control_msg(
                    &self.bus,
                    self.control_stream_id,
                    &PluginControlMessage::Notice {
                        code: NoticeCode::EncoderFallback,
                        message: format!("H.264 encoder failed ({err}); falling back to JPEG."),
                    },
                )
                .await;
            }
        }
        false
    }

    async fn process_frame(&mut self, frame: RawBgraFrame, force_dirty: bool) -> bool {
        if self.abr.is_paused() {
            self.last_captured_frame = Some(frame);
            return true;
        }

        let (bgra_owned, stride) = if frame.width != self.target_w || frame.height != self.target_h {
            resize_bgra_if_needed(
                &frame.data,
                frame.width,
                frame.height,
                frame.stride,
                self.target_w,
                self.target_h,
            )
        } else {
            (frame.data.clone(), frame.stride)
        };

        let delta = self
            .dirty
            .observe_bgra(&bgra_owned, self.target_w, self.target_h, stride);
        self.last_captured_frame = Some(frame.clone());

        if delta == FrameDelta::Unchanged && !force_dirty {
            // Static screen optimization: emit 0 frames / 0 bytes when unchanged.
            return true;
        }

        let now = Instant::now();
        let decision = self.abr.on_dirty_frame(now);
        let FrameDecision::Encode {
            force_keyframe,
            emit_config,
            bitrate_bps,
            jpeg_quality,
        } = decision
        else {
            return true;
        };

        match self.codec {
            VideoCodec::H264 => {
                if self.encoder.is_none() {
                    self.init_encoder().await;
                }
                let Some(ref mut enc) = self.encoder else {
                    return true;
                };
                if enc.dimensions() != (self.target_w, self.target_h) {
                    self.init_encoder().await;
                }
                let Some(ref mut enc) = self.encoder else {
                    return true;
                };
                enc.update_bitrate(bitrate_bps);

                let encoded: Option<EncodedFrame> = match enc.encode_bgra(
                    &bgra_owned,
                    self.target_w,
                    self.target_h,
                    stride,
                    frame.timestamp_us,
                    force_keyframe,
                ) {
                    Ok(v) => v,
                    Err(err) => {
                        eprintln!("[kettu-remote-desktop] H.264 encode error: {err}");
                        // Fall back cleanly to OpenH264 if hardware encoder errored mid-stream.
                        if enc.is_hardware() {
                            if let Ok(mut sw) = OpenH264Encoder::new(
                                self.target_w,
                                self.target_h,
                                self.abr.target_fps(),
                                bitrate_bps,
                            ) {
                                let res = sw
                                    .encode_bgra(
                                        &bgra_owned,
                                        self.target_w,
                                        self.target_h,
                                        stride,
                                        frame.timestamp_us,
                                        true,
                                    )
                                    .ok()
                                    .flatten();
                                self.encoder = Some(Box::new(sw));
                                self.last_sent_avcc = None;
                                let _ = send_control_msg(
                                    &self.bus,
                                    self.control_stream_id,
                                    &PluginControlMessage::Notice {
                                        code: NoticeCode::EncoderFallback,
                                        message: "Hardware H.264 encoder error; switched to software OpenH264.".into(),
                                    },
                                )
                                .await;
                                res
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    }
                };

                let Some(encoded) = encoded else {
                    return true;
                };

                let mut sent_config = false;
                if let Some(ref avcc) = encoded.avcc_config {
                    let config_changed = self.last_sent_avcc.as_deref() != Some(avcc.as_slice());
                    if emit_config || config_changed || self.last_sent_avcc.is_none() {
                        let cfg_seq = self.abr.alloc_seq();
                        let hdr = VideoFrameHeader::new(
                            FrameKind::H264Config,
                            self.active_display_index,
                            frame.cursor_included,
                            encoded.hardware_encoded,
                            cfg_seq,
                            frame.timestamp_us,
                            self.target_w as u16,
                            self.target_h as u16,
                            avcc.len() as u32,
                        );
                        if let Ok(pkt) = encode_video_packet(&hdr, avcc) {
                            if self
                                .bus
                                .send_data(self.video_stream_id, &pkt, SEND_CHUNK_TIMEOUT)
                                .await
                                .is_err()
                            {
                                return false;
                            }
                            self.last_sent_avcc = Some(avcc.clone());
                            sent_config = true;
                        }
                    }
                }

                let frame_seq = self.abr.alloc_seq();
                let kind = if encoded.is_keyframe {
                    FrameKind::H264Key
                } else {
                    FrameKind::H264Delta
                };
                let hdr = VideoFrameHeader::new(
                    kind,
                    self.active_display_index,
                    frame.cursor_included,
                    encoded.hardware_encoded,
                    frame_seq,
                    frame.timestamp_us,
                    self.target_w as u16,
                    self.target_h as u16,
                    encoded.payload.len() as u32,
                );
                if let Ok(pkt) = encode_video_packet(&hdr, &encoded.payload) {
                    if self
                        .bus
                        .send_data(self.video_stream_id, &pkt, SEND_CHUNK_TIMEOUT)
                        .await
                        .is_err()
                    {
                        return false;
                    }
                    self.abr
                        .on_media_frame_sent(frame_seq, encoded.is_keyframe, sent_config, Instant::now());
                }
            }
            VideoCodec::Jpeg => {
                let jpeg_bytes = match self.backend.encode_jpeg_fast(
                    &bgra_owned,
                    self.target_w,
                    self.target_h,
                    stride,
                    jpeg_quality,
                ) {
                    Some(fast) => fast,
                    None => match encode_jpeg_software(
                        &bgra_owned,
                        self.target_w,
                        self.target_h,
                        stride,
                        jpeg_quality,
                    ) {
                        Ok(sw) => sw,
                        Err(err) => {
                            eprintln!("[kettu-remote-desktop] JPEG encode error: {err}");
                            return true;
                        }
                    },
                };

                let frame_seq = self.abr.alloc_seq();
                let hdr = VideoFrameHeader::new(
                    FrameKind::JpegFrame,
                    self.active_display_index,
                    frame.cursor_included,
                    false,
                    frame_seq,
                    frame.timestamp_us,
                    self.target_w as u16,
                    self.target_h as u16,
                    jpeg_bytes.len() as u32,
                );
                if let Ok(pkt) = encode_video_packet(&hdr, &jpeg_bytes) {
                    if self
                        .bus
                        .send_data(self.video_stream_id, &pkt, SEND_CHUNK_TIMEOUT)
                        .await
                        .is_err()
                    {
                        return false;
                    }
                    self.abr
                        .on_media_frame_sent(frame_seq, true, emit_config, Instant::now());
                }
            }
        }
        true
    }

    async fn reconfigure_target(&mut self) {
        let disp = self.active_display();
        let (new_w, new_h) = compute_target_dimensions(disp.width, disp.height, self.abr.preset());
        let dims_changed = new_w != self.target_w || new_h != self.target_h;
        self.target_w = new_w;
        self.target_h = new_h;
        self.dirty.reset();
        self.abr.request_keyframe(true);

        if let Some(ref mut stream) = self.capture_stream {
            let _ = stream.reconfigure(disp.id, self.target_w, self.target_h, self.abr.target_fps());
        }
        if dims_changed && self.codec == VideoCodec::H264 {
            self.init_encoder().await;
        }
    }

    async fn handle_input(&mut self, event: rd_protocol::RemoteDesktopInputEvent) {
        // Hard security invariant: NEVER inject input when viewer is not in `control` mode.
        if self.mode != SessionMode::Control {
            return;
        }
        let display_id = self.active_display().id;
        match self
            .backend
            .inject_input(display_id, &event, self.map_primary_modifier)
        {
            InputResult::Ok(Some((x, y, visible, shape))) => {
                let _ = send_control_msg(
                    &self.bus,
                    self.control_stream_id,
                    &PluginControlMessage::CursorState {
                        x,
                        y,
                        visible,
                        shape,
                    },
                )
                .await;
            }
            InputResult::Ok(None) => {}
            InputResult::UipiBlocked(msg) => {
                let now = Instant::now();
                let should_send = self
                    .last_uipi_notice
                    .map(|t| now.duration_since(t) >= NOTICE_RATE_LIMIT)
                    .unwrap_or(true);
                if should_send {
                    self.last_uipi_notice = Some(now);
                    let _ = send_control_msg(
                        &self.bus,
                        self.control_stream_id,
                        &PluginControlMessage::Notice {
                            code: NoticeCode::UipiBlocked,
                            message: msg,
                        },
                    )
                    .await;
                }
            }
            InputResult::PermissionDenied(msg) => {
                let now = Instant::now();
                let should_send = self
                    .last_perm_notice
                    .map(|t| now.duration_since(t) >= NOTICE_RATE_LIMIT)
                    .unwrap_or(true);
                if should_send {
                    self.last_perm_notice = Some(now);
                    let _ = send_control_msg(
                        &self.bus,
                        self.control_stream_id,
                        &PluginControlMessage::Notice {
                            code: NoticeCode::PermissionLost,
                            message: msg,
                        },
                    )
                    .await;
                }
            }
        }
    }
}

async fn run_viewer_loop(
    backend: Arc<dyn PlatformBackend>,
    bus: StreamBusHandle,
    control_stream_id: u32,
    video_stream_id: u32,
    start: StartParams,
    mut cmd_rx: mpsc::Receiver<SessionCommand>,
) {
    let displays = backend.list_displays();
    let active_display_index = displays
        .iter()
        .find(|d| d.index == start.display_index)
        .map(|d| d.index)
        .or_else(|| displays.first().map(|d| d.index))
        .unwrap_or(0);

    let abr = AbrController::new(start.quality);
    let initial_display = displays
        .iter()
        .find(|d| d.index == active_display_index)
        .or_else(|| displays.first());
    let (src_w, src_h, disp_id) = initial_display
        .map(|d| (d.width, d.height, d.id))
        .unwrap_or((1280, 720, 1));
    let (target_w, target_h) = compute_target_dimensions(src_w, src_h, start.quality);

    let mut pipeline = ViewerPipeline {
        backend: Arc::clone(&backend),
        bus: bus.clone(),
        control_stream_id,
        video_stream_id,
        mode: start.mode,
        codec: start.codec,
        map_primary_modifier: start.map_primary_modifier,
        displays: displays.clone(),
        active_display_index,
        target_w,
        target_h,
        abr,
        dirty: FrameDirtyDetector::new(),
        encoder: None,
        last_sent_avcc: None,
        last_captured_frame: None,
        capture_stream: None,
        last_uipi_notice: None,
        last_perm_notice: None,
    };

    let hardware_used = pipeline.init_encoder().await;

    let ready_msg = PluginControlMessage::SessionReady {
        viewer_id: start.viewer_id.clone(),
        displays,
        active_display_index,
        codec: pipeline.codec,
        hardware: hardware_used,
        width: pipeline.target_w,
        height: pipeline.target_h,
    };
    if !send_control_msg(&bus, control_stream_id, &ready_msg).await {
        return;
    }

    let mut capture_rx: Option<mpsc::Receiver<CaptureEvent>> = match backend.start_capture(
        disp_id,
        pipeline.target_w,
        pipeline.target_h,
        pipeline.abr.target_fps(),
    ) {
        Ok((stream, rx)) => {
            pipeline.capture_stream = Some(stream);
            Some(rx)
        }
        Err(err) => {
            let _ = send_control_msg(
                &bus,
                control_stream_id,
                &PluginControlMessage::Notice {
                    code: NoticeCode::PermissionLost,
                    message: err,
                },
            )
            .await;
            None
        }
    };

    let mut last_frame_sent_at = Instant::now() - Duration::from_secs(1);

    loop {
        tokio::select! {
            biased;
            cmd = cmd_rx.recv() => {
                let Some(cmd) = cmd else { break };
                match cmd {
                    SessionCommand::Stop => break,
                    SessionCommand::DisplaysChanged(new_displays) => {
                        pipeline.displays = new_displays.clone();
                        if !pipeline.displays.iter().any(|d| d.index == pipeline.active_display_index) {
                            pipeline.active_display_index = pipeline.displays.first().map(|d| d.index).unwrap_or(0);
                            pipeline.reconfigure_target().await;
                        }
                        let _ = send_control_msg(
                            &bus,
                            control_stream_id,
                            &PluginControlMessage::DisplaysChanged {
                                displays: new_displays,
                                active_display_index: pipeline.active_display_index,
                            },
                        ).await;
                    }
                    SessionCommand::Control(ctrl) => {
                        match ctrl {
                            HostControlMessage::SessionSetMode { mode } => {
                                pipeline.mode = mode;
                            }
                            HostControlMessage::SessionSetQuality { quality } => {
                                pipeline.abr.set_quality(quality);
                                pipeline.reconfigure_target().await;
                            }
                            HostControlMessage::SessionSelectDisplay { display_index } => {
                                if pipeline.displays.iter().any(|d| d.index == display_index) {
                                    pipeline.active_display_index = display_index;
                                    pipeline.reconfigure_target().await;
                                    let _ = send_control_msg(
                                        &bus,
                                        control_stream_id,
                                        &PluginControlMessage::DisplaysChanged {
                                            displays: pipeline.displays.clone(),
                                            active_display_index: pipeline.active_display_index,
                                        },
                                    ).await;
                                }
                            }
                            HostControlMessage::SessionSetModifierMap { map_primary_modifier } => {
                                pipeline.map_primary_modifier = map_primary_modifier;
                            }
                            HostControlMessage::VideoPause { paused } => {
                                pipeline.abr.set_paused(paused);
                                if !paused {
                                    pipeline.dirty.reset();
                                    if let Some(cached) = pipeline.last_captured_frame.clone() {
                                        if !pipeline.process_frame(cached, true).await {
                                            break;
                                        }
                                        last_frame_sent_at = Instant::now();
                                    }
                                }
                            }
                            HostControlMessage::VideoRequestKeyframe => {
                                pipeline.abr.request_keyframe(true);
                                pipeline.dirty.reset();
                                if let Some(cached) = pipeline.last_captured_frame.clone() {
                                    if !pipeline.process_frame(cached, true).await {
                                        break;
                                    }
                                    last_frame_sent_at = Instant::now();
                                }
                            }
                            HostControlMessage::VideoAck { seq, decode_ms } => {
                                pipeline.abr.on_ack(seq, decode_ms, Instant::now());
                            }
                            HostControlMessage::Input { event } => {
                                pipeline.handle_input(event).await;
                            }
                            HostControlMessage::SessionStart { .. } => {}
                        }
                    }
                }
            }
            ev = async {
                match capture_rx.as_mut() {
                    Some(rx) => rx.recv().await,
                    None => std::future::pending::<Option<CaptureEvent>>().await,
                }
            } => {
                match ev {
                    Some(CaptureEvent::Frame(frame)) => {
                        let min_interval = pipeline.abr.frame_interval();
                        let now = Instant::now();
                        if now.duration_since(last_frame_sent_at) < min_interval && pipeline.last_captured_frame.is_some() {
                            pipeline.last_captured_frame = Some(frame);
                            continue;
                        }
                        if !pipeline.process_frame(frame, false).await {
                            break;
                        }
                        last_frame_sent_at = Instant::now();
                    }
                    Some(CaptureEvent::PermissionLost(msg)) => {
                        pipeline.capture_stream = None;
                        capture_rx = None;
                        let _ = send_control_msg(
                            &bus,
                            control_stream_id,
                            &PluginControlMessage::Notice {
                                code: NoticeCode::PermissionLost,
                                message: msg,
                            },
                        ).await;
                    }
                    None => {
                        capture_rx = None;
                    }
                }
            }
        }
    }

    // Explicitly drop capture stream & encoder to release OS resources immediately.
    pipeline.capture_stream = None;
    pipeline.encoder = None;
}
