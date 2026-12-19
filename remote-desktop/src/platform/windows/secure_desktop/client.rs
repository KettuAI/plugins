//! User-mode Named Pipe client and shared multi-viewer hub for the Windows Secure Desktop bridge.
//!
//! Runs inside the normal unprivileged `kettu-remote-desktop.exe` process. When the console
//! session is positively locked (`WTS_SESSIONSTATE_LOCK`) and the active input desktop leaves
//! `Default` (e.g., Windows lock screen `Winlogon`), `SecureBridgeHub` opens a single shared
//! Named Pipe connection to `\\.\pipe\KettuRemoteDesktopSecureBridge`, verifies that the pipe
//! server is owned strictly by `NT AUTHORITY\SYSTEM`, and fans out lock-screen BGRA frames and
//! cursor updates to all active viewer capture streams while routing live authorized control
//! input through the shared bridge.
//!
//! Unlocked secure desktops (such as UAC prompts) are never bridged and continue to use the
//! unprivileged local waiting screen.

use super::auth;
use super::pipe_io::{
    cancel_handle_io, connect_pipe_client, read_packet, write_packet, OwnedHandle,
};
use super::protocol::{
    decode_worker_payload, encode_client_msg, ClientMsg, WorkerControlMsg, WorkerMsg,
};
use super::BRIDGE_PIPE_NAME;
use crate::encoder::resize_bgra_if_needed;
use crate::platform::{CaptureEvent, CapturedFrame, InputResult};
use rd_protocol::{CursorShape, KeyAction, ModifierKey, RemoteDesktopInputEvent};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(3);
const SUBSCRIBER_WAIT_SLICE: Duration = Duration::from_millis(40);

/// Cloneable handle used by `WindowsBackend::inject_input` / `release_all_inputs` to forward live
/// control input while the secure-desktop bridge session is active.
#[derive(Clone)]
pub struct SecureInputHandle {
    pipe: Arc<OwnedHandle>,
    write_lock: Arc<Mutex<()>>,
    closed: Arc<AtomicBool>,
}

impl SecureInputHandle {
    fn new(pipe: Arc<OwnedHandle>, write_lock: Arc<Mutex<()>>, closed: Arc<AtomicBool>) -> Self {
        Self {
            pipe,
            write_lock,
            closed,
        }
    }

    fn send_msg(&self, msg: &ClientMsg) -> Result<(), String> {
        if self.closed.load(Ordering::Acquire) {
            return Err("secure-desktop bridge is closed".into());
        }
        let wire = encode_client_msg(msg)?;
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        if self.closed.load(Ordering::Acquire) {
            return Err("secure-desktop bridge is closed".into());
        }
        write_packet(self.pipe.raw(), &wire)
    }

    pub fn inject_input(
        &self,
        display_id: u32,
        event: &RemoteDesktopInputEvent,
        map_primary_modifier: bool,
    ) -> InputResult {
        if is_ctrl_alt_delete(event) {
            let _ = self.send_msg(&ClientMsg::SendSas);
            return InputResult::Ok(None);
        }
        let msg = ClientMsg::InjectInput {
            display_id,
            event: event.clone(),
            map_primary_modifier,
        };
        if let Err(err) = self.send_msg(&msg) {
            eprintln!("[kettu-remote-desktop] secure-desktop input forward failed: {err}");
        }
        InputResult::Ok(None)
    }

    pub fn release_all_inputs(&self) {
        let _ = self.send_msg(&ClientMsg::ReleaseAllInputs);
    }

    pub fn reconfigure(&self, display_id: u32, width: u32, height: u32, fps: u32) {
        let _ = self.send_msg(&ClientMsg::Reconfigure {
            display_id,
            width,
            height,
            fps,
        });
    }

    /// Marks the bridge closed and immediately cancels any pending overlapped pipe I/O without
    /// ever blocking on `write_lock` or pipe writes. Idempotent: repeated calls keep nudging
    /// `CancelIoEx` so no `CancelIoEx`-before-`ReadFile` race can leave a reader stranded.
    pub fn stop(&self) {
        self.closed.store(true, Ordering::Release);
        cancel_handle_io(self.pipe.raw());
    }
}

fn is_ctrl_alt_delete(event: &RemoteDesktopInputEvent) -> bool {
    match event {
        RemoteDesktopInputEvent::Key {
            code,
            action: KeyAction::Down,
            modifiers,
        } => {
            code == "Delete"
                && modifiers.contains(&ModifierKey::Ctrl)
                && modifiers.contains(&ModifierKey::Alt)
        }
        _ => false,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeOutcome {
    /// Service is not installed, not running, or refused connection. Caller should use fallback.
    Unavailable,
    /// Bridge streamed the secure desktop and exited cleanly because Windows returned to `Default`.
    ReturnedToDefault,
    /// Capture loop was stopped or the viewer disconnected.
    Stopped,
    /// Bridge connected but disconnected mid-session; caller should re-check desktop / retry.
    Disconnected,
}

#[derive(Clone)]
struct SharedFrame {
    bgra: Arc<Vec<u8>>,
    width: u32,
    height: u32,
    stride: u32,
    seq: u64,
}

#[derive(Clone, Copy)]
struct SharedCursor {
    x: f64,
    y: f64,
    visible: bool,
    shape: CursorShape,
    seq: u64,
}

struct SessionFeed {
    latest_frame: Option<SharedFrame>,
    latest_cursor: Option<SharedCursor>,
    finished: Option<BridgeOutcome>,
}

struct ActiveBridgeSession {
    epoch: u64,
    input_handle: SecureInputHandle,
    feed: Mutex<SessionFeed>,
    notify: Condvar,
}

impl ActiveBridgeSession {
    fn new(epoch: u64, input_handle: SecureInputHandle) -> Self {
        Self {
            epoch,
            input_handle,
            feed: Mutex::new(SessionFeed {
                latest_frame: None,
                latest_cursor: None,
                finished: None,
            }),
            notify: Condvar::new(),
        }
    }

    fn is_finished(&self) -> bool {
        self.feed
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .finished
            .is_some()
    }

    fn publish_frame(&self, bgra: Vec<u8>, width: u32, height: u32, stride: u32) {
        let mut feed = self.feed.lock().unwrap_or_else(|e| e.into_inner());
        let next_seq = feed.latest_frame.as_ref().map(|f| f.seq + 1).unwrap_or(1);
        feed.latest_frame = Some(SharedFrame {
            bgra: Arc::new(bgra),
            width,
            height,
            stride,
            seq: next_seq,
        });
        self.notify.notify_all();
    }

    fn publish_cursor(&self, x: f64, y: f64, visible: bool, shape: CursorShape) {
        let mut feed = self.feed.lock().unwrap_or_else(|e| e.into_inner());
        let next_seq = feed.latest_cursor.as_ref().map(|c| c.seq + 1).unwrap_or(1);
        feed.latest_cursor = Some(SharedCursor {
            x,
            y,
            visible,
            shape,
            seq: next_seq,
        });
        self.notify.notify_all();
    }

    fn mark_finished(&self, outcome: BridgeOutcome) {
        let mut feed = self.feed.lock().unwrap_or_else(|e| e.into_inner());
        if feed.finished.is_none() {
            feed.finished = Some(outcome);
        }
        self.notify.notify_all();
    }
}

struct HubSlot {
    epoch: u64,
    subscribers: usize,
    session: Arc<ActiveBridgeSession>,
}

struct HubState {
    next_epoch: u64,
    active: Option<HubSlot>,
}

/// Shared single-pipe, multi-subscriber hub owned by `WindowsBackend`.
///
/// Multiple concurrent viewers (e.g., View + Control) share one authenticated Named Pipe session
/// to `KettuRemoteDesktopBridge` without hitting `ERROR_PIPE_BUSY`. Dropping one viewer never
/// tears down the bridge or clears the shared input handle while another viewer is still active.
pub struct SecureBridgeHub {
    state: Mutex<HubState>,
    connect_lock: Mutex<()>,
}

impl Default for SecureBridgeHub {
    fn default() -> Self {
        Self::new()
    }
}

impl SecureBridgeHub {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(HubState {
                next_epoch: 1,
                active: None,
            }),
            connect_lock: Mutex::new(()),
        }
    }

    /// Returns the currently active `SecureInputHandle`, if a live shared bridge session exists.
    pub fn current_input_handle(&self) -> Option<SecureInputHandle> {
        let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let slot = guard.active.as_ref()?;
        if slot.session.is_finished() {
            return None;
        }
        Some(slot.session.input_handle.clone())
    }

    fn try_join_existing(&self) -> Option<Arc<ActiveBridgeSession>> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let slot = guard.active.as_mut()?;
        if slot.session.is_finished() {
            return None;
        }
        slot.subscribers += 1;
        Some(Arc::clone(&slot.session))
    }

    fn clear_slot_if_epoch(&self, epoch: u64) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if guard.active.as_ref().is_some_and(|s| s.epoch == epoch) {
            guard.active = None;
        }
    }

    fn release_subscriber(&self, epoch: u64) {
        let stop_handle = {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let Some(slot) = guard.active.as_mut() else {
                return;
            };
            if slot.epoch != epoch {
                return;
            }
            slot.subscribers = slot.subscribers.saturating_sub(1);
            if slot.subscribers == 0 {
                let removed = guard.active.take().expect("active slot present");
                removed.session.mark_finished(BridgeOutcome::Stopped);
                Some(removed.session.input_handle.clone())
            } else {
                None
            }
        };
        if let Some(handle) = stop_handle {
            handle.stop();
        }
    }

    fn acquire_or_connect(
        self: &Arc<Self>,
        initial_display: u32,
        initial_width: u32,
        initial_height: u32,
        initial_fps: u32,
    ) -> Result<Arc<ActiveBridgeSession>, BridgeOutcome> {
        if let Some(existing) = self.try_join_existing() {
            return Ok(existing);
        }

        let _connect_guard = self.connect_lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = self.try_join_existing() {
            return Ok(existing);
        }

        let Ok(pipe) = connect_pipe_client(BRIDGE_PIPE_NAME, 200) else {
            return Err(BridgeOutcome::Unavailable);
        };

        // Must Fix #1: strictly verify the pipe server kernel object is owned by LocalSystem
        // before exchanging any protocol messages or forwarding lock-screen input.
        if let Err(err) = auth::verify_pipe_server_is_system(pipe.raw()) {
            eprintln!(
                "[kettu-remote-desktop] rejected untrusted secure-desktop pipe server: {err}"
            );
            return Err(BridgeOutcome::Unavailable);
        }

        let pipe = Arc::new(pipe);
        let write_lock = Arc::new(Mutex::new(()));
        let closed = Arc::new(AtomicBool::new(false));
        let input_handle = SecureInputHandle::new(
            Arc::clone(&pipe),
            Arc::clone(&write_lock),
            Arc::clone(&closed),
        );

        let handshake_done = Arc::new(AtomicBool::new(false));
        let watcher_done = Arc::new(AtomicBool::new(false));
        let returned_default = Arc::new(AtomicBool::new(false));
        let unlocked_away = Arc::new(AtomicBool::new(false));
        let handshake_timed_out = Arc::new(AtomicBool::new(false));

        let epoch = {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let e = guard.next_epoch;
            guard.next_epoch = guard.next_epoch.wrapping_add(1).max(1);
            e
        };
        let session = Arc::new(ActiveBridgeSession::new(epoch, input_handle.clone()));

        // Spawn the watchdog BEFORE the Hello handshake so timeout / unlock / return-to-Default
        // reliably cancels even a stalled initial ReadFile or WriteFile.
        let handle_watch = input_handle.clone();
        let done_watch = Arc::clone(&watcher_done);
        let handshake_watch = Arc::clone(&handshake_done);
        let returned_watch = Arc::clone(&returned_default);
        let unlocked_watch = Arc::clone(&unlocked_away);
        let timeout_watch = Arc::clone(&handshake_timed_out);
        let handshake_deadline = Instant::now() + HANDSHAKE_TIMEOUT;
        let watcher = match std::thread::Builder::new()
            .name("kettu-rd-sec-watch".into())
            .spawn(move || {
                let mut cancelling = false;
                while !done_watch.load(Ordering::Acquire) {
                    if !cancelling {
                        if super::super::desktop::default_is_input() {
                            returned_watch.store(true, Ordering::Release);
                            cancelling = true;
                        } else if !super::super::desktop::is_session_locked() {
                            // Session unlocked (e.g. UAC prompt or transition); stop bridge.
                            unlocked_watch.store(true, Ordering::Release);
                            cancelling = true;
                        } else if !handshake_watch.load(Ordering::Acquire)
                            && Instant::now() >= handshake_deadline
                        {
                            timeout_watch.store(true, Ordering::Release);
                            cancelling = true;
                        }
                    }
                    if cancelling {
                        handle_watch.stop();
                        std::thread::sleep(Duration::from_millis(40));
                    } else {
                        std::thread::sleep(Duration::from_millis(80));
                    }
                }
            }) {
            Ok(join) => join,
            Err(err) => {
                eprintln!("[kettu-remote-desktop] secure-desktop watchdog spawn failed: {err}");
                input_handle.stop();
                return Err(BridgeOutcome::Disconnected);
            }
        };

        let handshake_res = match read_packet(pipe.raw())
            .and_then(|(tag, payload)| decode_worker_payload(tag, payload))
        {
            Ok(WorkerMsg::Control(WorkerControlMsg::Hello {
                desktop_name,
                session_id,
            })) => {
                eprintln!(
                    "[kettu-remote-desktop] secure-desktop bridge connected (session={session_id}, desktop={desktop_name})"
                );
                Ok(())
            }
            Ok(WorkerMsg::Control(WorkerControlMsg::Error { message })) => {
                eprintln!(
                    "[kettu-remote-desktop] secure-desktop bridge rejected connection: {message}"
                );
                Err(BridgeOutcome::Unavailable)
            }
            Ok(WorkerMsg::Control(WorkerControlMsg::DesktopReturnedToDefault)) => {
                Err(BridgeOutcome::ReturnedToDefault)
            }
            Ok(other) => {
                eprintln!(
                    "[kettu-remote-desktop] secure-desktop bridge unexpected handshake: {other:?}"
                );
                Err(BridgeOutcome::Unavailable)
            }
            Err(err) => {
                if returned_default.load(Ordering::Acquire)
                    || super::super::desktop::default_is_input()
                {
                    Err(BridgeOutcome::ReturnedToDefault)
                } else if unlocked_away.load(Ordering::Acquire)
                    || !super::super::desktop::is_session_locked()
                {
                    Err(BridgeOutcome::Unavailable)
                } else if handshake_timed_out.load(Ordering::Acquire) {
                    eprintln!("[kettu-remote-desktop] secure-desktop bridge handshake timed out");
                    Err(BridgeOutcome::Unavailable)
                } else {
                    eprintln!(
                        "[kettu-remote-desktop] secure-desktop bridge handshake failed: {err}"
                    );
                    Err(BridgeOutcome::Unavailable)
                }
            }
        };

        if let Err(early_outcome) = handshake_res {
            watcher_done.store(true, Ordering::Release);
            input_handle.stop();
            let _ = watcher.join();
            return Err(early_outcome);
        }

        if let Err(err) = input_handle.send_msg(&ClientMsg::StartCapture {
            display_id: initial_display,
            width: initial_width,
            height: initial_height,
            fps: initial_fps.clamp(1, 20),
        }) {
            eprintln!("[kettu-remote-desktop] secure-desktop StartCapture failed: {err}");
            watcher_done.store(true, Ordering::Release);
            input_handle.stop();
            let _ = watcher.join();
            return Err(
                if returned_default.load(Ordering::Acquire)
                    || super::super::desktop::default_is_input()
                {
                    BridgeOutcome::ReturnedToDefault
                } else {
                    BridgeOutcome::Disconnected
                },
            );
        }

        handshake_done.store(true, Ordering::Release);

        // Publish active session with subscribers = 1 before spawning the reader thread so
        // concurrent viewers can immediately join and input forwarding becomes active.
        {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            guard.active = Some(HubSlot {
                epoch,
                subscribers: 1,
                session: Arc::clone(&session),
            });
        }

        let hub_bg = Arc::clone(self);
        let session_bg = Arc::clone(&session);
        let pipe_bg = Arc::clone(&pipe);
        let handle_bg = input_handle.clone();
        let watcher_done_bg = Arc::clone(&watcher_done);
        let returned_bg = Arc::clone(&returned_default);
        let unlocked_bg = Arc::clone(&unlocked_away);

        let watcher_slot = Arc::new(Mutex::new(Some(watcher)));
        let watcher_bg = Arc::clone(&watcher_slot);
        let reader_spawn = std::thread::Builder::new()
            .name("kettu-rd-sec-reader".into())
            .spawn(move || {
                let outcome = loop {
                    match read_packet(pipe_bg.raw())
                        .and_then(|(tag, payload)| decode_worker_payload(tag, payload))
                    {
                        Ok(WorkerMsg::Frame(frame)) => {
                            session_bg.publish_frame(
                                frame.bgra,
                                frame.width,
                                frame.height,
                                frame.stride,
                            );
                        }
                        Ok(WorkerMsg::Control(WorkerControlMsg::Cursor {
                            x,
                            y,
                            visible,
                            shape,
                        })) => {
                            session_bg.publish_cursor(x, y, visible, shape);
                        }
                        Ok(WorkerMsg::Control(WorkerControlMsg::DesktopReturnedToDefault)) => {
                            eprintln!(
                                "[kettu-remote-desktop] secure-desktop bridge: desktop returned to Default; handing back to user-mode DXGI"
                            );
                            break BridgeOutcome::ReturnedToDefault;
                        }
                        Ok(WorkerMsg::Control(WorkerControlMsg::Error { message })) => {
                            eprintln!(
                                "[kettu-remote-desktop] secure-desktop bridge error: {message}"
                            );
                            break BridgeOutcome::Unavailable;
                        }
                        Ok(WorkerMsg::Control(WorkerControlMsg::Hello { .. })) => {}
                        Err(err) => {
                            if returned_bg.load(Ordering::Acquire)
                                || super::super::desktop::default_is_input()
                            {
                                break BridgeOutcome::ReturnedToDefault;
                            } else if unlocked_bg.load(Ordering::Acquire)
                                || !super::super::desktop::is_session_locked()
                            {
                                break BridgeOutcome::Unavailable;
                            } else if handle_bg.closed.load(Ordering::Acquire) {
                                break BridgeOutcome::Stopped;
                            } else {
                                eprintln!(
                                    "[kettu-remote-desktop] secure-desktop bridge read ended: {err}"
                                );
                                break BridgeOutcome::Disconnected;
                            }
                        }
                    }
                };

                watcher_done_bg.store(true, Ordering::Release);
                handle_bg.stop();
                session_bg.mark_finished(outcome);
                hub_bg.clear_slot_if_epoch(epoch);
                if let Some(w) = watcher_bg.lock().unwrap_or_else(|e| e.into_inner()).take() {
                    let _ = w.join();
                }
            });

        if let Err(err) = reader_spawn {
            eprintln!("[kettu-remote-desktop] secure-desktop reader spawn failed: {err}");
            watcher_done.store(true, Ordering::Release);
            input_handle.stop();
            session.mark_finished(BridgeOutcome::Disconnected);
            self.clear_slot_if_epoch(epoch);
            if let Some(w) = watcher_slot.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _ = w.join();
            }
            return Err(BridgeOutcome::Disconnected);
        }

        Ok(session)
    }

    /// Attaches one viewer's capture loop as a subscriber to the shared secure-desktop bridge
    /// until Windows returns to `Default`, the session unlocks, the viewer stops, or the bridge
    /// disconnects.
    #[allow(clippy::too_many_arguments)]
    pub(in crate::platform::windows) fn run_subscriber(
        self: &Arc<Self>,
        stop: &Arc<AtomicBool>,
        tx: &mpsc::Sender<CaptureEvent>,
        desktop: &mut super::super::desktop::DesktopStream,
        cfg: &Arc<Mutex<super::super::WinCaptureConfig>>,
        capture_start: Instant,
        initial_display: u32,
        initial_width: u32,
        initial_height: u32,
        initial_fps: u32,
        emit_cursor: &mut impl FnMut(f64, f64, bool, CursorShape),
    ) -> BridgeOutcome {
        if stop.load(Ordering::Relaxed) || tx.is_closed() {
            return BridgeOutcome::Stopped;
        }

        let session = match self.acquire_or_connect(
            initial_display,
            initial_width,
            initial_height,
            initial_fps,
        ) {
            Ok(s) => s,
            Err(outcome) => return outcome,
        };

        struct SubscriberGuard {
            hub: Arc<SecureBridgeHub>,
            epoch: u64,
        }
        impl Drop for SubscriberGuard {
            fn drop(&mut self) {
                self.hub.release_subscriber(self.epoch);
            }
        }
        let _sub_guard = SubscriberGuard {
            hub: Arc::clone(self),
            epoch: session.epoch,
        };

        // Force reliable delivery for the first frame from the secure-desktop source.
        desktop.force_reliable_next_frame();

        let mut last_frame_seq = 0u64;
        let mut last_cursor_seq = 0u64;
        let mut last_cfg = (initial_display, initial_width, initial_height, initial_fps);

        loop {
            if stop.load(Ordering::Relaxed) || tx.is_closed() {
                return BridgeOutcome::Stopped;
            }

            // Forward viewer display/resolution/fps changes if updated.
            let next_cfg = {
                let mut g = cfg.lock().unwrap_or_else(|e| e.into_inner());
                if g.dirty {
                    g.dirty = false;
                    Some((g.display_id, g.width, g.height, g.fps))
                } else {
                    None
                }
            };
            if let Some((d, w, h, f)) = next_cfg {
                if (d, w, h, f) != last_cfg {
                    last_cfg = (d, w, h, f);
                    session.input_handle.reconfigure(d, w, h, f.clamp(1, 20));
                }
            }

            let (frame_opt, cursor_opt, finished_opt) = {
                let mut feed = session.feed.lock().unwrap_or_else(|e| e.into_inner());
                let has_new_frame = feed
                    .latest_frame
                    .as_ref()
                    .is_some_and(|f| f.seq > last_frame_seq);
                let has_new_cursor = feed
                    .latest_cursor
                    .as_ref()
                    .is_some_and(|c| c.seq > last_cursor_seq);
                if !has_new_frame && !has_new_cursor && feed.finished.is_none() {
                    let (guard, _) = session
                        .notify
                        .wait_timeout(feed, SUBSCRIBER_WAIT_SLICE)
                        .unwrap_or_else(|e| e.into_inner());
                    feed = guard;
                }
                let f = feed
                    .latest_frame
                    .as_ref()
                    .filter(|f| f.seq > last_frame_seq)
                    .cloned();
                let c = feed.latest_cursor.filter(|c| c.seq > last_cursor_seq);
                let fin = feed.finished;
                (f, c, fin)
            };

            if let Some(frame) = frame_opt {
                last_frame_seq = frame.seq;
                let ts_us = capture_start.elapsed().as_micros() as u64;
                let (_, target_w, target_h, _) = last_cfg;
                let (out_bgra, out_w, out_h, out_stride) =
                    if frame.width != target_w || frame.height != target_h {
                        let (buf, stride) = resize_bgra_if_needed(
                            frame.bgra.as_slice(),
                            frame.width,
                            frame.height,
                            frame.stride as usize,
                            target_w,
                            target_h,
                        );
                        (buf, target_w, target_h, stride)
                    } else {
                        (
                            frame.bgra.as_ref().clone(),
                            frame.width,
                            frame.height,
                            frame.stride as usize,
                        )
                    };
                let captured = CapturedFrame::from_bgra(
                    out_bgra, out_w, out_h, out_stride, ts_us, false, None,
                );
                if !desktop.frame(tx, captured) {
                    return BridgeOutcome::Stopped;
                }
            }

            if let Some(cursor) = cursor_opt {
                last_cursor_seq = cursor.seq;
                emit_cursor(cursor.x, cursor.y, cursor.visible, cursor.shape);
            }

            if let Some(outcome) = finished_opt {
                return outcome;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::HANDLE;

    fn dummy_input_handle() -> (SecureInputHandle, Arc<AtomicBool>) {
        let pipe = Arc::new(OwnedHandle(HANDLE::default()));
        let write_lock = Arc::new(Mutex::new(()));
        let closed = Arc::new(AtomicBool::new(false));
        let handle = SecureInputHandle::new(pipe, write_lock, Arc::clone(&closed));
        (handle, closed)
    }

    #[test]
    fn detects_ctrl_alt_delete_press_only() {
        let down = RemoteDesktopInputEvent::Key {
            code: "Delete".into(),
            action: KeyAction::Down,
            modifiers: vec![ModifierKey::Ctrl, ModifierKey::Alt],
        };
        assert!(is_ctrl_alt_delete(&down));

        let up = RemoteDesktopInputEvent::Key {
            code: "Delete".into(),
            action: KeyAction::Up,
            modifiers: vec![ModifierKey::Ctrl, ModifierKey::Alt],
        };
        assert!(!is_ctrl_alt_delete(&up));

        let plain_del = RemoteDesktopInputEvent::Key {
            code: "Delete".into(),
            action: KeyAction::Down,
            modifiers: vec![],
        };
        assert!(!is_ctrl_alt_delete(&plain_del));
    }

    #[test]
    fn hub_keeps_bridge_alive_until_last_subscriber_leaves_and_guards_epochs() {
        let hub = SecureBridgeHub::new();
        let (h1, closed1) = dummy_input_handle();
        let session1 = Arc::new(ActiveBridgeSession::new(1, h1));
        {
            let mut guard = hub.state.lock().unwrap();
            guard.active = Some(HubSlot {
                epoch: 1,
                subscribers: 1,
                session: Arc::clone(&session1),
            });
        }

        // Second viewer joins existing active bridge without opening a second pipe.
        let joined = hub.try_join_existing().expect("second subscriber joins");
        assert_eq!(joined.epoch, 1);
        assert!(hub.current_input_handle().is_some());

        // First viewer leaves: bridge and input handle MUST stay alive for second viewer.
        hub.release_subscriber(1);
        assert!(!closed1.load(Ordering::Acquire));
        assert!(hub.current_input_handle().is_some());

        // Stale epoch release cannot disturb active epoch 1.
        hub.release_subscriber(99);
        assert!(!closed1.load(Ordering::Acquire));
        assert!(hub.current_input_handle().is_some());

        // Last viewer leaves: bridge stops and clears shared input handle.
        hub.release_subscriber(1);
        assert!(closed1.load(Ordering::Acquire));
        assert!(hub.current_input_handle().is_none());
    }
}
