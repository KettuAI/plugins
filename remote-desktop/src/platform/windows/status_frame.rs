//! Render a non-interactive waiting screen into a new memory bitmap.
//! No desktop DC, window, screenshot or cached desktop pixels are used.

use super::{desktop::Status, CapturedFrame};
use std::mem::size_of;
use std::sync::Arc;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{COLORREF, RECT};
use windows::Win32::Globalization::GetUserDefaultUILanguage;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, DrawTextW, GdiFlush,
    SelectObject, SetBkMode, SetTextColor, ANTIALIASED_QUALITY, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH, DIB_RGB_COLORS, DT_CENTER,
    DT_NOPREFIX, DT_SINGLELINE, DT_VCENTER, FW_NORMAL, FW_SEMIBOLD, HDC, OUT_DEFAULT_PRECIS,
    TRANSPARENT,
};

const BACKGROUND: [u8; 4] = [0x23, 0x1b, 0x13, 0xff];

fn message(status: Status, chinese: bool) -> (&'static str, &'static str) {
    match (status, chinese) {
        (Status::Locked, true) => ("远端电脑已锁屏", "请在被控电脑上解锁，画面将自动恢复。"),
        (Status::Unavailable, true) => (
            "远端桌面暂不可用",
            "请在被控电脑上检查系统提示，画面将自动恢复。",
        ),
        (Status::Locked, false) => (
            "Remote computer locked",
            "Unlock the computer locally to resume sharing.",
        ),
        (Status::Unavailable, false) => (
            "Desktop unavailable",
            "Check the remote computer. Sharing will resume automatically.",
        ),
    }
}

struct Canvas {
    dc: HDC,
    width: i32,
    height: i32,
}

impl Canvas {
    fn line(&self, text: &str, face: PCWSTR, y: i32, size: i32, bold: bool, color: u32) {
        let scale = (self.width as f32 / 800.0).min(self.height as f32 / 540.0);
        let height = ((size as f32 * scale).round() as i32).max(1);
        let center = self.height / 2 + (y as f32 * scale).round() as i32;
        let mut rect = RECT {
            left: 0,
            top: center - height,
            right: self.width,
            bottom: center + height,
        };
        let mut text: Vec<u16> = text.encode_utf16().collect();
        unsafe {
            let font = CreateFontW(
                -height,
                0,
                0,
                0,
                if bold { FW_SEMIBOLD } else { FW_NORMAL }.0 as i32,
                0,
                0,
                0,
                DEFAULT_CHARSET.0 as u32,
                OUT_DEFAULT_PRECIS.0 as u32,
                CLIP_DEFAULT_PRECIS.0 as u32,
                ANTIALIASED_QUALITY.0 as u32,
                DEFAULT_PITCH.0 as u32,
                face,
            );
            let previous = SelectObject(self.dc, font);
            SetTextColor(self.dc, COLORREF(color));
            DrawTextW(
                self.dc,
                &mut text,
                &mut rect,
                DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX,
            );
            if !previous.is_invalid() {
                SelectObject(self.dc, previous);
            }
            if !font.is_invalid() {
                let _ = DeleteObject(font);
            }
        }
    }

    fn paint(&self, pixels: &mut [u8], status: Status, chinese: bool) {
        let Some(bytes) = (self.width as usize)
            .checked_mul(self.height as usize)
            .and_then(|area| area.checked_mul(4))
        else {
            return;
        };
        if self.width <= 0 || self.height <= 0 || pixels.len() != bytes {
            return;
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: self.width,
                biHeight: -self.height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = std::ptr::null_mut();
        unsafe {
            let Ok(bitmap) = CreateDIBSection(self.dc, &info, DIB_RGB_COLORS, &mut bits, None, 0)
            else {
                return;
            };
            let previous = SelectObject(self.dc, bitmap);
            if !previous.is_invalid() && !bits.is_null() {
                // The 32-bit top-down DIB has exactly width * height * 4 bytes.
                std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits.cast(), pixels.len());
                SetBkMode(self.dc, TRANSPARENT);
                let (title, detail) = message(status, chinese);
                let face = if chinese {
                    w!("Microsoft YaHei UI")
                } else {
                    w!("Segoe UI")
                };
                let icon = match status {
                    Status::Locked => "\u{e72e}",
                    Status::Unavailable => "\u{e946}",
                };
                self.line(icon, w!("Segoe MDL2 Assets"), -78, 48, false, 0xbfdb72);
                self.line(title, face, -10, 32, true, 0xfff9f3);
                self.line(detail, face, 39, 19, false, 0xd8c7b5);
                self.line(
                    "Kettu Remote Desktop",
                    w!("Segoe UI"),
                    102,
                    14,
                    false,
                    0xa8937f,
                );
                if GdiFlush().as_bool() {
                    std::ptr::copy_nonoverlapping(bits.cast(), pixels.as_mut_ptr(), pixels.len());
                }
            }
            if !previous.is_invalid() {
                SelectObject(self.dc, previous);
            }
            let _ = DeleteObject(bitmap);
        }
    }
}

impl Drop for Canvas {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteDC(self.dc);
        }
    }
}

pub(super) fn render(
    status: Status,
    width: u32,
    height: u32,
    timestamp_us: u64,
) -> Arc<CapturedFrame> {
    // Bound even a malformed display size. The existing encoder scales the
    // result to the negotiated dimensions for very large and rotated displays.
    let scale = (1920.0 / width.max(1) as f64)
        .min(1920.0 / height.max(1) as f64)
        .min(1.0);
    let width = ((width as f64 * scale) as u32 & !1).max(16);
    let height = ((height as f64 * scale) as u32 & !1).max(16);
    let mut pixels = BACKGROUND.repeat(width as usize * height as usize);
    let dc = unsafe { CreateCompatibleDC(None) };
    if !dc.is_invalid() {
        let canvas = Canvas {
            dc,
            width: width as i32,
            height: height as i32,
        };
        let chinese = unsafe { GetUserDefaultUILanguage() } & 0x03ff == 0x04;
        canvas.paint(&mut pixels, status, chinese);
    }
    CapturedFrame::from_bgra(
        pixels,
        width,
        height,
        width as usize * 4,
        timestamp_us,
        true,
        Some(true),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_status_messages_are_visible_and_distinct_in_each_language() {
        for chinese in [false, true] {
            let dc = unsafe { CreateCompatibleDC(None) };
            assert!(!dc.is_invalid());
            let canvas = Canvas {
                dc,
                width: 960,
                height: 540,
            };
            let mut frames = Vec::new();
            for reason in [Status::Locked, Status::Unavailable] {
                let mut pixels = BACKGROUND.repeat(960 * 540);
                canvas.paint(&mut pixels, reason, chinese);
                let visible = pixels
                    .chunks(4)
                    .filter(|p| p[..3] != BACKGROUND[..3])
                    .count();
                assert!(
                    visible > 1_000 && visible < 80_000,
                    "expected legible status, got {visible}"
                );
                assert!(pixels
                    .chunks(960 * 4)
                    .all(|row| row[..4] == BACKGROUND && row[row.len() - 4..] == BACKGROUND));
                frames.push(pixels);
            }
            assert_ne!(frames[0], frames[1]);
        }
    }

    #[test]
    fn status_frame_uses_bounded_even_dimensions_and_no_remote_cursor() {
        for (width, height, expected) in [
            (0, 0, (16, 16)),
            (401, 301, (400, 300)),
            (3840, 2160, (1920, 1080)),
            (2160, 3840, (1080, 1920)),
            (u32::MAX, 16, (1920, 16)),
        ] {
            let frame = render(Status::Locked, width, height, 77);
            assert_eq!((frame.width, frame.height), expected);
            assert_eq!(frame.timestamp_us, 77);
            assert!(frame.cursor_included);
            assert_eq!(frame.dirty_hint, Some(true));
            frame
                .with_bgra(|pixels, stride| {
                    assert_eq!(stride, frame.width as usize * 4);
                    assert_eq!(pixels.len(), stride * frame.height as usize);
                })
                .unwrap();
        }
    }
}
