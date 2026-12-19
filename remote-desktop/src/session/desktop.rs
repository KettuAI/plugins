//! Keep the same viewer streams across a Windows desktop interruption.
//! Only a newly delivered desktop keyframe can make input eligible again.

use super::{CapturedFrame, IdrReason, VideoCodec, ViewerInput, ViewerPipeline};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc,
};
use std::time::{Duration, Instant};

#[derive(Default)]
pub(super) struct Revision {
    pub(super) source: Option<Arc<AtomicU64>>,
    seen: u64,
}

impl Revision {
    pub(super) fn pending(&self) -> bool {
        self.source
            .as_ref()
            .is_some_and(|source| source.load(Ordering::Acquire) != self.seen)
    }
}

pub(super) struct DesktopDelivery {
    input: ViewerInput,
    pub(super) generation: u64,
    pub(super) suspended: bool,
    pub(super) awaiting_keyframe: bool,
    pub(super) retry_at: Option<Instant>,
}

impl DesktopDelivery {
    pub(super) fn new(input: ViewerInput) -> Self {
        let awaiting_keyframe = !input.routing().desktop_ready;
        Self {
            input,
            generation: 0,
            suspended: false,
            awaiting_keyframe,
            retry_at: None,
        }
    }

    /// Static content may have only one capture. Reuse it if the encoder
    /// needed warm-up input or the transport dropped the first keyframe.
    pub(super) fn submitted(&mut self, now: Instant) {
        if self.awaiting_keyframe {
            self.retry_at = Some(now + Duration::from_millis(250));
        }
    }

    pub(super) fn pause(
        &mut self,
        pending: &mut Option<Arc<CapturedFrame>>,
        cached: &mut Option<Arc<CapturedFrame>>,
    ) {
        self.retry_at = None;
        // If the encoder was busy, the only copy of a static transition
        // can still be in the pending slot. Keep it for the resume IDR.
        if self.awaiting_keyframe {
            if let Some(frame) = pending.take() {
                *cached = Some(frame);
            }
        }
    }

    pub(super) fn retry_due(&mut self) -> bool {
        if self
            .retry_at
            .is_some_and(|deadline| deadline <= Instant::now())
        {
            self.retry_at = None;
            return true;
        }
        false
    }

    pub(super) fn keyframe_sent(&mut self) {
        if self.awaiting_keyframe {
            self.awaiting_keyframe = false;
            self.retry_at = None;
            if !self.suspended {
                self.input.routing().desktop_ready = true;
            }
        }
    }

    pub(super) fn stale(&self, generation: u64) -> bool {
        self.generation != generation || self.input.routing().desktop_revision.pending()
    }

    async fn transition(&mut self, interruption: Option<u64>) {
        self.suspended = interruption.is_some();
        self.generation = self.generation.wrapping_add(1);
        self.awaiting_keyframe = true;
        self.retry_at = None;
        if let Some(revision) = interruption {
            let was_ready = {
                let mut st = self.input.routing();
                let was_ready = st.desktop_ready;
                st.desktop_revision.seen = revision;
                st.desktop_ready = false;
                st.invalidate();
                was_ready
            };
            if was_ready {
                self.input.release().await;
            }
        }
    }
}

impl ViewerPipeline {
    pub(super) async fn change_desktop(&mut self, interruption: Option<u64>) {
        self.desktop.transition(interruption).await;
        let had_encoded_frames = self.last_frame.take().is_some();
        self.pending_frame = None;
        self.tail_timer_deadline = None;
        self.static_refine_deadline = None;
        self.refined_since_last_motion = false;
        self.dirty.reset();
        self.last_sent_avcc = None;
        self.abr.reset_frame_history(IdrReason::Reconfigure);
        // Retire delayed hardware output and reference pictures, even at
        // identical dimensions. Late results also carry the old generation.
        if had_encoded_frames && self.codec == VideoCodec::H264 {
            self.reset_encoder().await;
        }
        self.next_due = Instant::now();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::{tests::test_input, InputTaskCommand};

    #[tokio::test]
    async fn a_pending_switch_blocks_input_and_late_outputs_before_video_catches_up() {
        let (input, mut rx) = test_input();
        let source = Arc::new(AtomicU64::new(0));
        input.routing().desktop_revision.source = Some(source.clone());
        let mut desktop = DesktopDelivery::new(input.clone());
        let original_grant = input.routing().grant().unwrap();
        source.store(1, Ordering::Release);
        assert!(input.routing().grant().is_none());
        assert!(desktop.stale(0));
        desktop.transition(Some(1)).await;
        assert!(matches!(rx.try_recv(), Ok(InputTaskCommand::ReleaseAll)));
        assert!(!desktop.stale(1));
        desktop.keyframe_sent();
        assert!(input.routing().grant().is_none());
        desktop.transition(None).await;
        assert!(desktop.stale(1));
        assert!(input.routing().grant().is_none());
        // A second lock wins a race against the keyframe for the first unlock.
        source.store(2, Ordering::Release);
        desktop.keyframe_sent();
        assert!(input.routing().grant().is_none());
        desktop.transition(Some(2)).await;
        desktop.transition(None).await;
        desktop.keyframe_sent();
        assert_ne!(input.routing().grant().unwrap(), original_grant);
        assert!(!desktop.stale(4));
        assert!(desktop.stale(2));
    }

    #[tokio::test]
    async fn pausing_with_a_busy_encoder_keeps_the_only_transition_frame() {
        let (input, _rx) = test_input();
        let mut desktop = DesktopDelivery::new(input);
        let mut cached = None;
        for interruption in [Some(1), None] {
            desktop.transition(interruption).await;
            let frame = CapturedFrame::from_bgra(
                vec![0; 16 * 16 * 4],
                16,
                16,
                64,
                42,
                interruption.is_some(),
                Some(true),
            );
            let mut pending = Some(frame.clone());
            desktop.submitted(Instant::now());
            desktop.pause(&mut pending, &mut cached);
            assert!(desktop.retry_at.is_none());
            assert!(pending.is_none());
            assert!(Arc::ptr_eq(cached.as_ref().unwrap(), &frame));
            desktop.pause(&mut pending, &mut cached);
            assert!(Arc::ptr_eq(cached.as_ref().unwrap(), &frame));
            desktop.keyframe_sent();
        }
    }

    #[tokio::test]
    async fn a_late_keyframe_cannot_undo_disconnect_or_reschedule_retries() {
        let (input, _rx) = test_input();
        let mut desktop = DesktopDelivery::new(input.clone());
        desktop.transition(Some(1)).await;
        desktop.transition(None).await;
        desktop.submitted(Instant::now() - Duration::from_millis(300));
        assert!(desktop.retry_due());
        assert!(!desktop.retry_due());
        input.revoke();
        desktop.keyframe_sent();
        desktop.submitted(Instant::now());
        assert!(desktop.retry_at.is_none());
        assert!(input.routing().grant().is_none());
    }
}
