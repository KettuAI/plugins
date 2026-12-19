//! Real control decoder, session manager, encoder and bus. The capture source
//! and OS input sink are in-memory doubles; no actual keyboard events are sent.

use super::*;
use rd_protocol::VideoFrameHeader;
use tokio::io::DuplexStream;

struct Viewer {
    backend: Arc<TrackingInputBackend>,
    manager: SessionManager,
    server: DuplexStream,
    capture: mpsc::Sender<CaptureEvent>,
    bus: BusFrameDecoder,
    video: VideoPacketDecoder,
    control: ControlMessageDecoder,
    pending: VecDeque<VideoFrameHeader>,
    ready_count: usize,
    last_seq: u32,
}

async fn wait_for(mut condition: impl FnMut() -> bool) {
    tokio::time::timeout(Duration::from_secs(3), async {
        while !condition() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("timed out waiting for input or capture");
}

impl Viewer {
    async fn start(codec: VideoCodec, mode: SessionMode, video_credit: u32) -> Self {
        let (client_io, server) = tokio::io::duplex(256 * 1024);
        let client = StreamBusClient::from_async_stream(client_io);
        let backend = TrackingInputBackend::with_frame_gate(true);
        let mut manager = SessionManager::new(backend.clone(), client.handle);
        for (id, channel, credit) in [(2, "rd/control", 262_144), (4, "rd/video", video_credit)] {
            let payload = serde_json::from_value(serde_json::json!({
                "channel": channel, "initWindow": credit, "meta": { "viewerId": "windows" }
            }))
            .unwrap();
            manager.handle_open(id, payload).await;
        }
        let start = encode_control_message(&HostControlMessage::SessionStart {
            viewer_id: "windows".into(),
            mode,
            quality: QualityPreset::Smooth,
            codec,
            display_index: 0,
            map_primary_modifier: false,
            local_cursor: true,
            transport_hint: None,
        })
        .unwrap();
        // Split the length prefix across the same stream the controller uses.
        manager.handle_data(2, &start[..3]).await;
        manager.handle_data(2, &start[3..]).await;
        wait_for(|| backend.capture.lock().unwrap().is_some()).await;
        let capture = backend.capture.lock().unwrap().as_ref().unwrap().clone();
        Self {
            backend,
            manager,
            server,
            capture,
            bus: BusFrameDecoder::new(),
            video: VideoPacketDecoder::new(),
            control: ControlMessageDecoder::new(),
            pending: VecDeque::new(),
            ready_count: 0,
            last_seq: 0,
        }
    }

    async fn command(&mut self, msg: HostControlMessage) {
        self.manager
            .handle_data(2, &encode_control_message(&msg).unwrap())
            .await;
    }

    fn input(&self) -> &ViewerInput {
        &self.manager.running["windows"].input
    }

    async fn press_key(&mut self) {
        self.command(HostControlMessage::Input {
            event: RemoteDesktopInputEvent::Key {
                code: "ControlLeft".into(),
                action: rd_protocol::KeyAction::Down,
                modifiers: vec![rd_protocol::ModifierKey::Ctrl],
            },
        })
        .await;
    }

    async fn push(&self, status: bool, ts: u64) {
        let frame = CapturedFrame::from_bgra(
            vec![if status { 0x20 } else { 0xc0 }; 320 * 180 * 4],
            320,
            180,
            320 * 4,
            ts,
            status,
            Some(true),
        );
        let event = if status {
            CaptureEvent::DesktopUnavailable {
                revision: ts,
                frame,
            }
        } else {
            CaptureEvent::Frame(frame)
        };
        self.capture.send(event).await.unwrap();
    }

    async fn next_packet(&mut self) -> VideoFrameHeader {
        let mut buf = [0; 4096];
        tokio::time::timeout(Duration::from_secs(4), async {
            loop {
                if let Some(packet) = self.pending.pop_front() {
                    assert!(packet.seq > self.last_seq);
                    self.last_seq = packet.seq;
                    return packet;
                }
                let n = self.server.read(&mut buf).await.unwrap();
                assert!(n > 0, "unexpected bus closure");
                for frame in self.bus.push(&buf[..n]).unwrap() {
                    match (frame.frame_type, frame.stream_id) {
                        (BusFrameType::Data, 2) => {
                            for msg in self
                                .control
                                .push::<PluginControlMessage>(&frame.payload)
                                .unwrap()
                            {
                                if matches!(msg, PluginControlMessage::SessionReady { .. }) {
                                    self.ready_count += 1;
                                }
                            }
                        }
                        (BusFrameType::Data, 4) => {
                            for packet in self.video.push(&frame.payload).unwrap() {
                                assert!(!packet.payload.is_empty());
                                if packet.header.frame_kind == FrameKind::JpegFrame {
                                    assert!(packet.payload.starts_with(&[0xff, 0xd8]));
                                }
                                self.pending.push_back(packet.header);
                            }
                        }
                        (BusFrameType::Ack | BusFrameType::Credit, _) => {}
                        other => panic!("unexpected stream event {other:?}"),
                    }
                }
            }
        })
        .await
        .expect("no video packet")
    }

    async fn expect_key(&mut self, codec: VideoCodec, ts: u64, status: bool) {
        let kind = match codec {
            VideoCodec::H264 => {
                let config = self.next_packet().await;
                assert_eq!(config.frame_kind, FrameKind::H264Config);
                assert_eq!(config.timestamp_us, ts);
                FrameKind::H264Key
            }
            VideoCodec::Jpeg => FrameKind::JpegFrame,
        };
        let key = self.next_packet().await;
        assert_eq!(
            (key.frame_kind, key.timestamp_us, key.cursor_included()),
            (kind, ts, status)
        );
        assert_eq!(self.ready_count, 1);
    }
}

#[tokio::test]
async fn locked_start_and_relock_resume_on_one_h264_or_jpeg_stream() {
    for codec in [VideoCodec::H264, VideoCodec::Jpeg] {
        let mut viewer = Viewer::start(codec, SessionMode::Control, 1_048_576).await;
        assert!(viewer.input().routing().grant().is_none());
        viewer.press_key().await;
        viewer.push(true, 10).await;
        viewer.expect_key(codec, 10, true).await;
        assert!(viewer.input().routing().grant().is_none());
        viewer.press_key().await;
        viewer.push(false, 20).await;
        viewer.expect_key(codec, 20, false).await;
        assert!(viewer.input().routing().grant().is_some());
        assert!(viewer
            .backend
            .injected_key_events
            .lock()
            .unwrap()
            .is_empty());
        viewer.press_key().await;
        wait_for(|| viewer.backend.has_held()).await;
        viewer.push(true, 30).await;
        viewer.expect_key(codec, 30, true).await;
        wait_for(|| !viewer.backend.has_held()).await;
        assert_eq!(viewer.backend.release_count(), 1);
        viewer
            .command(HostControlMessage::VideoRequestKeyframe)
            .await;
        viewer.expect_key(codec, 30, true).await;
        viewer
            .command(HostControlMessage::SessionSetMode {
                mode: SessionMode::View,
            })
            .await;
        viewer.push(false, 40).await;
        viewer.expect_key(codec, 40, false).await;
        assert!(viewer.input().routing().grant().is_none());
        viewer
            .command(HostControlMessage::SessionSetMode {
                mode: SessionMode::Control,
            })
            .await;
        viewer.press_key().await;
        wait_for(|| viewer.backend.has_held()).await;
        viewer.manager.handle_stream_closed(4).await;
        wait_for(|| !viewer.backend.has_held() && viewer.capture.is_closed()).await;
    }
}

#[tokio::test]
async fn a_paused_or_read_only_viewer_cannot_resume_input_by_switching_desktops() {
    let mut viewer = Viewer::start(VideoCodec::Jpeg, SessionMode::View, 1_048_576).await;
    viewer.push(true, 100).await;
    viewer.expect_key(VideoCodec::Jpeg, 100, true).await;
    viewer
        .command(HostControlMessage::SessionSetMode {
            mode: SessionMode::Control,
        })
        .await;
    viewer.press_key().await;
    viewer
        .command(HostControlMessage::VideoPause { paused: true })
        .await;
    viewer.push(false, 200).await;
    wait_for(|| viewer.capture.capacity() == viewer.capture.max_capacity()).await;
    viewer.press_key().await;
    assert!(viewer.input().routing().grant().is_none());
    viewer
        .command(HostControlMessage::VideoPause { paused: false })
        .await;
    viewer.expect_key(VideoCodec::Jpeg, 200, false).await;
    assert!(viewer.input().routing().grant().is_some());
    assert!(viewer
        .backend
        .injected_key_events
        .lock()
        .unwrap()
        .is_empty());
    viewer.push(true, 300).await;
    viewer.expect_key(VideoCodec::Jpeg, 300, true).await;
    viewer.manager.disconnect_all().await;
    wait_for(|| viewer.capture.is_closed()).await;
}

#[tokio::test]
async fn a_single_static_status_frame_survives_credit_timeout_without_more_captures() {
    let mut viewer = Viewer::start(VideoCodec::H264, SessionMode::Control, 0).await;
    viewer.push(true, 1000).await;
    tokio::time::sleep(VIDEO_CREDIT_TIMEOUT + Duration::from_millis(150)).await;
    let credit = BusFrame {
        frame_type: BusFrameType::Credit,
        stream_id: 4,
        payload: Bytes::copy_from_slice(&encode_credit_payload(1_048_576)),
    };
    viewer
        .server
        .write_all(&encode_bus_frame(&credit).unwrap())
        .await
        .unwrap();
    viewer.expect_key(VideoCodec::H264, 1000, true).await;
    assert!(viewer.input().routing().grant().is_none());
    viewer.manager.disconnect_all().await;
}

#[tokio::test]
async fn unexpected_capture_exit_revokes_control_and_releases_pressed_keys() {
    let mut viewer = Viewer::start(VideoCodec::Jpeg, SessionMode::Control, 1_048_576).await;
    viewer.push(false, 12).await;
    viewer.expect_key(VideoCodec::Jpeg, 12, false).await;
    viewer.press_key().await;
    wait_for(|| viewer.backend.has_held()).await;
    let input = viewer.input().clone();
    viewer.backend.capture.lock().unwrap().take();
    drop(viewer.capture);
    wait_for(|| input.routing().stopped && !viewer.backend.has_held()).await;
    assert!(input.routing().grant().is_none());
    viewer.manager.disconnect_all().await;
}

#[tokio::test]
async fn pause_and_demotion_before_the_video_channel_opens_are_preserved() {
    let (client_io, _server) = tokio::io::duplex(256 * 1024);
    let client = StreamBusClient::from_async_stream(client_io);
    let backend = TrackingInputBackend::new();
    let mut manager = SessionManager::new(backend.clone(), client.handle);
    let open = |channel: &str| {
        serde_json::from_value(serde_json::json!({
            "channel": channel, "meta": { "viewerId": "early" }
        }))
        .unwrap()
    };
    manager.handle_open(2, open("rd/control")).await;
    for msg in [
        HostControlMessage::SessionStart {
            viewer_id: "early".into(),
            mode: SessionMode::Control,
            quality: QualityPreset::Smooth,
            codec: VideoCodec::Jpeg,
            display_index: 0,
            map_primary_modifier: false,
            local_cursor: true,
            transport_hint: None,
        },
        HostControlMessage::VideoPause { paused: true },
        HostControlMessage::SessionSetMode {
            mode: SessionMode::View,
        },
        HostControlMessage::Input {
            event: RemoteDesktopInputEvent::Text {
                text: "discard".into(),
            },
        },
    ] {
        manager
            .handle_data(2, &encode_control_message(&msg).unwrap())
            .await;
    }
    manager.handle_open(4, open("rd/video")).await;
    let input = manager.running["early"].input.clone();
    assert!(input.routing().paused);
    assert_eq!(input.routing().mode, SessionMode::View);
    manager
        .dispatch_control_message(
            "early",
            99,
            HostControlMessage::VideoPause { paused: false },
        )
        .await;
    assert!(input.routing().paused);
    assert!(input.routing().grant().is_none());
    manager.disconnect_all().await;
}
