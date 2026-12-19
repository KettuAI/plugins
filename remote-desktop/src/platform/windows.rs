//! Windows native backend using official Microsoft `windows` bindings:
//! - Multi-monitor DXGI Desktop Duplication (`IDXGIOutputDuplication`) with `next_due` pixel-copy
//!   gating, `AccumulatedFrames` + `GetFrameDirtyRects` dirty detection, `cursor_included = false`,
//!   and `GetFramePointerShape` / `GetCursorInfo` cursor state emission
//! - Windows Media Foundation hardware H.264 encoder MFT (`CODECAPI_AVLowLatencyMode`, NV12 input,
//!   automatic NVENC / Quick Sync / AMF selection, async & sync MFT handling) with automatic
//!   OpenH264 fallback when no hardware MFT is available
//! - `SendInput` absolute virtual-desktop mouse, relative trackpad, wheel, W3C keycode, and
//!   atomic UTF-16 `KEYEVENTF_UNICODE` text injection (including surrogate pairs)
//! - Foreground window UIPI elevation integrity check (`notice { code: "uipi_blocked" }`)

#![cfg(target_os = "windows")]

mod desktop;
pub mod secure_desktop;
mod status_frame;

use crate::encoder::{
    bgra_to_nv12, resize_bgra_if_needed, AsyncEncodedOutput, EncodeOptions, EncodedFrame,
    VideoEncoder,
};
use crate::frame_transform::{
    rgb10a2_pq_to_sdr_bgra, rgb10a2_sdr_to_bgra, rgba8_to_bgra8, rotate_bgra_into,
    scrgb_f16_to_sdr_bgra, sdr_white_scale_from_display_config, DisplayRotation,
    DEFAULT_HDR_SDR_WHITE_SCALE, SCRGB_REFERENCE_WHITE_NITS,
};
use crate::platform::{CaptureEvent, CaptureStream, CapturedFrame, InputResult, PlatformBackend};
use crate::win_input::{WinKeyEvent, WindowsInputTracker};
use rd_protocol::{
    annex_b_to_avcc_sample, build_avcc_config_multi, CursorShape, DisplayInfo, KeyAction,
    MouseButton, MouseButtonAction, PermissionKind, PermissionsState, RemoteDesktopInputEvent,
};
use std::cell::Cell;
use std::ffi::c_void;
use std::mem::{size_of, ManuallyDrop};
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use windows::core::{Interface, VARIANT};
use windows::Win32::Devices::Display::{
    DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QueryDisplayConfig,
    DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL, DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
    DISPLAYCONFIG_DEVICE_INFO_HEADER, DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_PATH_INFO,
    DISPLAYCONFIG_SDR_WHITE_LEVEL, DISPLAYCONFIG_SOURCE_DEVICE_NAME, QDC_ONLY_ACTIVE_PATHS,
};
use windows::Win32::Foundation::{
    CloseHandle, ERROR_ACCESS_DENIED, ERROR_SUCCESS, HANDLE, POINT, RECT,
};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_UNKNOWN, D3D_FEATURE_LEVEL_11_0};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_CPU_ACCESS_READ,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_SDK_VERSION,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020, DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709,
    DXGI_COLOR_SPACE_RGB_STUDIO_G2084_NONE_P2020, DXGI_COLOR_SPACE_TYPE, DXGI_FORMAT,
    DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_B8G8R8A8_UNORM_SRGB, DXGI_FORMAT_R10G10B10A2_UNORM,
    DXGI_FORMAT_R16G16B16A16_FLOAT, DXGI_FORMAT_R8G8B8A8_UNORM, DXGI_FORMAT_R8G8B8A8_UNORM_SRGB,
    DXGI_FORMAT_UNKNOWN, DXGI_MODE_ROTATION, DXGI_MODE_ROTATION_IDENTITY,
    DXGI_MODE_ROTATION_ROTATE180, DXGI_MODE_ROTATION_ROTATE270, DXGI_MODE_ROTATION_ROTATE90,
    DXGI_MODE_ROTATION_UNSPECIFIED,
};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter, IDXGIAdapter1, IDXGIFactory1, IDXGIOutput1, IDXGIOutput5,
    IDXGIOutput6, IDXGIOutputDuplication, IDXGIResource, DXGI_ERROR_ACCESS_LOST,
    DXGI_ERROR_NOT_FOUND, DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO,
    DXGI_OUTDUPL_POINTER_SHAPE_INFO, DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME,
};
use windows::Win32::Media::MediaFoundation::{
    eAVEncCommonRateControlMode_CBR, eAVEncCommonRateControlMode_LowDelayVBR,
    eAVEncH264VProfile_Base, eAVEncH264VProfile_Main, CODECAPI_AVEncCommonMeanBitRate,
    CODECAPI_AVEncCommonQualityVsSpeed, CODECAPI_AVEncCommonRateControlMode,
    CODECAPI_AVEncMPVDefaultBPictureCount, CODECAPI_AVEncMPVGOPSize,
    CODECAPI_AVEncVideoForceKeyFrame, CODECAPI_AVLowLatencyMode, ICodecAPI, IMFActivate,
    IMFMediaBuffer, IMFMediaEventGenerator, IMFMediaType, IMFSample, IMFTransform,
    METransformHaveOutput, METransformNeedInput, MFCreateMediaType, MFCreateMemoryBuffer,
    MFCreateSample, MFMediaType_Video, MFShutdown, MFStartup, MFTEnumEx,
    MFT_FRIENDLY_NAME_Attribute, MFVideoFormat_H264, MFVideoFormat_NV12,
    MFVideoInterlace_Progressive, MFSTARTUP_NOSOCKET, MFT_CATEGORY_VIDEO_ENCODER,
    MFT_ENUM_FLAG_HARDWARE, MFT_ENUM_FLAG_SORTANDFILTER, MFT_MESSAGE_COMMAND_FLUSH,
    MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, MFT_MESSAGE_NOTIFY_END_OF_STREAM,
    MFT_MESSAGE_NOTIFY_START_OF_STREAM, MFT_OUTPUT_DATA_BUFFER,
    MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES, MFT_OUTPUT_STREAM_PROVIDES_SAMPLES,
    MFT_REGISTER_TYPE_INFO, MF_EVENT_FLAG_NONE, MF_EVENT_FLAG_NO_WAIT, MF_E_NOTACCEPTING,
    MF_E_NO_EVENTS_AVAILABLE, MF_E_TRANSFORM_NEED_MORE_INPUT, MF_E_TRANSFORM_STREAM_CHANGE,
    MF_MT_AVG_BITRATE, MF_MT_FRAME_RATE, MF_MT_FRAME_SIZE, MF_MT_INTERLACE_MODE, MF_MT_MAJOR_TYPE,
    MF_MT_MPEG2_PROFILE, MF_MT_SUBTYPE, MF_TRANSFORM_ASYNC, MF_TRANSFORM_ASYNC_UNLOCK, MF_VERSION,
};
use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT_MULTITHREADED};
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, SetThreadDpiAwarenessContext,
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
    KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MAPVK_VK_TO_VSC,
    MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorInfo, GetCursorPos, GetForegroundWindow, GetSystemMetrics, GetWindowThreadProcessId,
    LoadCursorW, CURSORINFO, CURSOR_SHOWING, HCURSOR, IDC_CROSS, IDC_HAND, IDC_IBEAM, IDC_SIZENS,
    IDC_SIZEWE, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
    WHEEL_DELTA,
};

thread_local! {
    static COM_INIT_DONE: Cell<bool> = const { Cell::new(false) };
}

fn ensure_mta_com() {
    COM_INIT_DONE.with(|done| {
        if !done.get() {
            let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            done.set(true);
        }
    });
}

#[inline]
fn pack_u32_pair(high: u32, low: u32) -> u64 {
    ((high as u64) << 32) | (low as u64)
}

fn vendor_encoder_priority(name: &str) -> u8 {
    let lower = name.to_ascii_lowercase();
    if lower.contains("nvidia") || lower.contains("nvenc") {
        0
    } else if lower.contains("intel") || lower.contains("quick sync") || lower.contains("qsv") {
        1
    } else if lower.contains("amd") || lower.contains("amf") || lower.contains("radeon") {
        2
    } else {
        3
    }
}

fn read_activate_friendly_name(activate: &IMFActivate) -> String {
    let len = match unsafe { activate.GetStringLength(&MFT_FRIENDLY_NAME_Attribute) } {
        Ok(l) if l > 0 && l < 512 => l as usize,
        _ => return String::new(),
    };
    let mut buf = vec![0u16; len + 1];
    if unsafe { activate.GetString(&MFT_FRIENDLY_NAME_Attribute, &mut buf, None) }.is_ok() {
        let nul = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..nul])
    } else {
        String::new()
    }
}

/// Enumerates hardware H.264 Media Foundation encoder MFTs ordered by preferred vendor
/// (NVENC, Intel Quick Sync, AMD AMF, then other hardware MFTs).
fn enumerate_hw_h264_activates() -> Vec<(String, IMFActivate)> {
    let input_info = MFT_REGISTER_TYPE_INFO {
        guidMajorType: MFMediaType_Video,
        guidSubtype: MFVideoFormat_NV12,
    };
    let output_info = MFT_REGISTER_TYPE_INFO {
        guidMajorType: MFMediaType_Video,
        guidSubtype: MFVideoFormat_H264,
    };
    let mut raw_ptr: *mut Option<IMFActivate> = ptr::null_mut();
    let mut count: u32 = 0;

    let res = unsafe {
        MFTEnumEx(
            MFT_CATEGORY_VIDEO_ENCODER,
            MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
            Some(&input_info),
            Some(&output_info),
            &mut raw_ptr,
            &mut count,
        )
    };
    if res.is_err() || raw_ptr.is_null() || count == 0 {
        if !raw_ptr.is_null() {
            unsafe { CoTaskMemFree(Some(raw_ptr.cast())) };
        }
        return Vec::new();
    }

    let mut out = Vec::with_capacity(count as usize);
    unsafe {
        let slice = std::slice::from_raw_parts_mut(raw_ptr, count as usize);
        for slot in slice.iter_mut() {
            if let Some(act) = slot.take() {
                let name = read_activate_friendly_name(&act);
                out.push((name, act));
            }
        }
        CoTaskMemFree(Some(raw_ptr.cast()));
    }

    out.sort_by_key(|(name, _)| vendor_encoder_priority(name));
    out
}

/// Windows Media Foundation hardware H.264 encoder MFT (NVENC / Quick Sync / AMF) with
/// `CODECAPI_AVLowLatencyMode`, NV12 SIMD input, and both async and sync MFT handling.
pub struct MediaFoundationH264Encoder {
    mft: IMFTransform,
    codec_api: Option<ICodecAPI>,
    event_gen: Option<IMFMediaEventGenerator>,
    is_async: bool,
    pending_need_input: u32,
    width: u32,
    height: u32,
    fps: u32,
    bitrate_bps: u32,
    nv12_buf: Vec<u8>,
    last_avcc: Option<Vec<u8>>,
    last_pts_100ns: i64,
    mf_started: bool,
}

// Safety: `MediaFoundationH264Encoder` owns its MTA COM `IMFTransform` exclusively and is only
// invoked sequentially from one viewer encoding thread.
unsafe impl Send for MediaFoundationH264Encoder {}

impl MediaFoundationH264Encoder {
    pub fn probe_hardware_available() -> bool {
        Self::new(320, 180, 30, 800_000).is_some()
    }

    pub fn new(width: u32, height: u32, fps: u32, bitrate_bps: u32) -> Option<Self> {
        ensure_mta_com();
        if unsafe { MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET) }.is_err() {
            return None;
        }

        let even_w = (width & !1).max(16);
        let even_h = (height & !1).max(16);
        let clamped_fps = fps.clamp(1, 60);
        let clamped_bps = bitrate_bps.clamp(200_000, 30_000_000);

        let candidates = enumerate_hw_h264_activates();
        for (_name, activate) in candidates {
            if let Ok(enc) =
                Self::try_init_activate(&activate, even_w, even_h, clamped_fps, clamped_bps)
            {
                return Some(enc);
            }
        }

        let _ = unsafe { MFShutdown() };
        None
    }

    fn try_init_activate(
        activate: &IMFActivate,
        width: u32,
        height: u32,
        fps: u32,
        bitrate_bps: u32,
    ) -> windows::core::Result<Self> {
        let mft: IMFTransform = unsafe { activate.ActivateObject()? };

        let mut is_async = false;
        let mut event_gen: Option<IMFMediaEventGenerator> = None;
        if let Ok(attrs) = unsafe { mft.GetAttributes() } {
            if unsafe { attrs.GetUINT32(&MF_TRANSFORM_ASYNC) }.unwrap_or(0) != 0 {
                unsafe { attrs.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1)? };
                event_gen = Some(mft.cast::<IMFMediaEventGenerator>()?);
                is_async = true;
            }
        }

        let codec_api: Option<ICodecAPI> = mft.cast().ok();
        if let Some(ref api) = codec_api {
            Self::configure_codec_api(api, fps, bitrate_bps);
        }

        // Configure H.264 output media type first (required by Media Foundation encoder MFTs).
        let set_output_with_profile = |profile: u32| -> windows::core::Result<()> {
            let out_type: IMFMediaType = unsafe { MFCreateMediaType()? };
            unsafe {
                out_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
                out_type.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)?;
                out_type.SetUINT32(&MF_MT_AVG_BITRATE, bitrate_bps)?;
                out_type.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
                out_type.SetUINT64(&MF_MT_FRAME_SIZE, pack_u32_pair(width, height))?;
                out_type.SetUINT64(&MF_MT_FRAME_RATE, pack_u32_pair(fps, 1))?;
                let _ = out_type.SetUINT32(&MF_MT_MPEG2_PROFILE, profile);
                mft.SetOutputType(0, &out_type, 0)?;
            }
            Ok(())
        };

        if set_output_with_profile(eAVEncH264VProfile_Main.0 as u32).is_err() {
            set_output_with_profile(eAVEncH264VProfile_Base.0 as u32)?;
        }

        // Configure NV12 input media type.
        let in_type: IMFMediaType = unsafe { MFCreateMediaType()? };
        unsafe {
            in_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
            in_type.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)?;
            in_type.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
            in_type.SetUINT64(&MF_MT_FRAME_SIZE, pack_u32_pair(width, height))?;
            in_type.SetUINT64(&MF_MT_FRAME_RATE, pack_u32_pair(fps, 1))?;
            mft.SetInputType(0, &in_type, 0)?;
        }

        // Re-apply low-latency & rate-control codec properties after media types are bound
        // (some GPU drivers only accept ICodecAPI values post-SetInputType).
        if let Some(ref api) = codec_api {
            Self::configure_codec_api(api, fps, bitrate_bps);
        }

        unsafe {
            let _ = mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
            let _ = mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
        }

        let nv12_len = ((width as usize) * (height as usize) * 3) / 2;
        Ok(Self {
            mft,
            codec_api,
            event_gen,
            is_async,
            pending_need_input: 0,
            width,
            height,
            fps,
            bitrate_bps,
            nv12_buf: vec![0u8; nv12_len],
            last_avcc: None,
            last_pts_100ns: 0,
            mf_started: true,
        })
    }

    fn configure_codec_api(api: &ICodecAPI, fps: u32, bitrate_bps: u32) {
        unsafe {
            let low_lat = VARIANT::from(true);
            let _ = api.SetValue(&CODECAPI_AVLowLatencyMode, &low_lat);

            let rc_ldvbr = VARIANT::from(eAVEncCommonRateControlMode_LowDelayVBR.0 as u32);
            if api
                .SetValue(&CODECAPI_AVEncCommonRateControlMode, &rc_ldvbr)
                .is_err()
            {
                let rc_cbr = VARIANT::from(eAVEncCommonRateControlMode_CBR.0 as u32);
                let _ = api.SetValue(&CODECAPI_AVEncCommonRateControlMode, &rc_cbr);
            }

            let br = VARIANT::from(bitrate_bps);
            let _ = api.SetValue(&CODECAPI_AVEncCommonMeanBitRate, &br);

            // Strictly zero B-frames for minimal encode/decode latency.
            let b_frames = VARIANT::from(0u32);
            let _ = api.SetValue(&CODECAPI_AVEncMPVDefaultBPictureCount, &b_frames);

            // Long GOP: avoid periodic IDR storms; explicit IDRs use CODECAPI_AVEncVideoForceKeyFrame.
            let gop = VARIANT::from(fps.saturating_mul(600).max(300));
            let _ = api.SetValue(&CODECAPI_AVEncMPVGOPSize, &gop);

            // Favor low-latency encoding speed.
            let speed = VARIANT::from(20u32);
            let _ = api.SetValue(&CODECAPI_AVEncCommonQualityVsSpeed, &speed);
        }
    }

    fn apply_bitrate_live(&self, bitrate_bps: u32) {
        if let Some(ref api) = self.codec_api {
            let val = VARIANT::from(bitrate_bps.clamp(200_000, 30_000_000));
            unsafe {
                let _ = api.SetValue(&CODECAPI_AVEncCommonMeanBitRate, &val);
            }
        }
    }

    fn create_nv12_sample(&self, pts_100ns: i64, duration_100ns: i64) -> Result<IMFSample, String> {
        let len = self.nv12_buf.len() as u32;
        let buffer: IMFMediaBuffer = unsafe { MFCreateMemoryBuffer(len) }
            .map_err(|e| format!("MFCreateMemoryBuffer: {e}"))?;
        let mut dst_ptr: *mut u8 = ptr::null_mut();
        unsafe {
            buffer
                .Lock(&mut dst_ptr, None, None)
                .map_err(|e| format!("IMFMediaBuffer::Lock: {e}"))?;
            ptr::copy_nonoverlapping(self.nv12_buf.as_ptr(), dst_ptr, self.nv12_buf.len());
            let _ = buffer.Unlock();
            buffer
                .SetCurrentLength(len)
                .map_err(|e| format!("SetCurrentLength: {e}"))?;
        }
        let sample: IMFSample =
            unsafe { MFCreateSample() }.map_err(|e| format!("MFCreateSample: {e}"))?;
        unsafe {
            sample
                .AddBuffer(&buffer)
                .map_err(|e| format!("IMFSample::AddBuffer: {e}"))?;
            let _ = sample.SetSampleTime(pts_100ns);
            let _ = sample.SetSampleDuration(duration_100ns);
        }
        Ok(sample)
    }

    fn pull_output_frame(&mut self) -> Result<Option<EncodedFrame>, String> {
        let stream_info = unsafe { self.mft.GetOutputStreamInfo(0) }
            .map_err(|e| format!("GetOutputStreamInfo: {e}"))?;
        let mft_provides = (stream_info.dwFlags
            & ((MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0)
                as u32))
            != 0;

        let prealloc_sample = if mft_provides {
            None
        } else {
            let alloc_size = stream_info
                .cbSize
                .max((self.width * self.height).max(256 * 1024));
            let buf = unsafe { MFCreateMemoryBuffer(alloc_size) }
                .map_err(|e| format!("MFCreateMemoryBuffer(out): {e}"))?;
            let sample =
                unsafe { MFCreateSample() }.map_err(|e| format!("MFCreateSample(out): {e}"))?;
            unsafe {
                sample
                    .AddBuffer(&buf)
                    .map_err(|e| format!("AddBuffer(out): {e}"))?;
            }
            Some(sample)
        };

        let mut out_buf = [MFT_OUTPUT_DATA_BUFFER {
            dwStreamID: 0,
            pSample: ManuallyDrop::new(prealloc_sample),
            dwStatus: 0,
            pEvents: ManuallyDrop::new(None),
        }];
        let mut status: u32 = 0;

        let res = unsafe { self.mft.ProcessOutput(0, &mut out_buf, &mut status) };

        // Always reclaim ManuallyDrop COM fields to prevent leaks on every exit path.
        let out_sample = unsafe { ManuallyDrop::take(&mut out_buf[0].pSample) };
        let _out_events = unsafe { ManuallyDrop::take(&mut out_buf[0].pEvents) };

        if let Err(err) = res {
            if err.code() == MF_E_TRANSFORM_NEED_MORE_INPUT {
                return Ok(None);
            }
            if err.code() == MF_E_TRANSFORM_STREAM_CHANGE {
                if let Ok(new_type) = unsafe { self.mft.GetOutputAvailableType(0, 0) } {
                    let _ = unsafe { self.mft.SetOutputType(0, &new_type, 0) };
                }
                return Ok(None);
            }
            return Err(format!("IMFTransform::ProcessOutput: {err}"));
        }

        let Some(sample) = out_sample else {
            return Ok(None);
        };

        let contig = unsafe { sample.ConvertToContiguousBuffer() }
            .map_err(|e| format!("ConvertToContiguousBuffer: {e}"))?;
        let mut data_ptr: *mut u8 = ptr::null_mut();
        let mut cur_len: u32 = 0;
        let annex_b = unsafe {
            contig
                .Lock(&mut data_ptr, None, Some(&mut cur_len))
                .map_err(|e| format!("IMFMediaBuffer::Lock(out): {e}"))?;
            let bytes = if !data_ptr.is_null() && cur_len > 0 {
                std::slice::from_raw_parts(data_ptr, cur_len as usize).to_vec()
            } else {
                Vec::new()
            };
            let _ = contig.Unlock();
            bytes
        };

        if annex_b.is_empty() {
            return Ok(None);
        }

        let conv = annex_b_to_avcc_sample(&annex_b);
        if conv.avcc_sample.is_empty() {
            return Ok(None);
        }

        let avcc_config = if !conv.sps_list.is_empty() && !conv.pps_list.is_empty() {
            let cfg = build_avcc_config_multi(&conv.sps_list, &conv.pps_list)
                .map_err(|e| format!("failed to build avcC from MF SPS/PPS: {e}"))?;
            self.last_avcc = Some(cfg.clone());
            Some(cfg)
        } else if conv.is_keyframe {
            self.last_avcc.clone()
        } else {
            None
        };

        Ok(Some(EncodedFrame {
            avcc_config,
            payload: conv.avcc_sample,
            is_keyframe: conv.is_keyframe,
            hardware_encoded: true,
        }))
    }

    fn encode_async_mft(&mut self, sample: &IMFSample) -> Result<Option<EncodedFrame>, String> {
        let Some(event_gen) = self.event_gen.clone() else {
            return Err("Async MFT missing IMFMediaEventGenerator".into());
        };
        let mut latest_output: Option<EncodedFrame> = None;

        // 1. Wait for `METransformNeedInput` (or consume a cached input token).
        if self.pending_need_input > 0 {
            self.pending_need_input -= 1;
        } else {
            let mut spins = 0u32;
            loop {
                spins += 1;
                if spins > 16 {
                    return Err("Async MFT did not request input".into());
                }
                let ev = unsafe { event_gen.GetEvent(MF_EVENT_FLAG_NONE) }
                    .map_err(|e| format!("IMFMediaEventGenerator::GetEvent(in): {e}"))?;
                let ev_type =
                    unsafe { ev.GetType() }.map_err(|e| format!("IMFMediaEvent::GetType: {e}"))?;
                if ev_type == METransformNeedInput.0 as u32 {
                    break;
                } else if ev_type == METransformHaveOutput.0 as u32 {
                    if let Some(frame) = self.pull_output_frame()? {
                        latest_output = Some(frame);
                    }
                }
            }
        }

        unsafe { self.mft.ProcessInput(0, sample, 0) }
            .map_err(|e| format!("IMFTransform::ProcessInput(async): {e}"))?;

        // 2. Drain output event(s) for low-latency 1-in-1-out emission.
        for _ in 0..8 {
            let flags = if latest_output.is_some() {
                MF_EVENT_FLAG_NO_WAIT
            } else {
                MF_EVENT_FLAG_NONE
            };
            match unsafe { event_gen.GetEvent(flags) } {
                Ok(ev) => {
                    let ev_type = unsafe { ev.GetType() }
                        .map_err(|e| format!("IMFMediaEvent::GetType: {e}"))?;
                    if ev_type == METransformHaveOutput.0 as u32 {
                        if let Some(frame) = self.pull_output_frame()? {
                            latest_output = Some(frame);
                            break;
                        }
                    } else if ev_type == METransformNeedInput.0 as u32 {
                        // Encoder wants another warm-up input before emitting output.
                        self.pending_need_input = self.pending_need_input.saturating_add(1);
                        break;
                    }
                }
                Err(err) if err.code() == MF_E_NO_EVENTS_AVAILABLE => break,
                Err(err) => return Err(format!("IMFMediaEventGenerator::GetEvent(out): {err}")),
            }
        }

        Ok(latest_output)
    }

    fn encode_sync_mft(&mut self, sample: &IMFSample) -> Result<Option<EncodedFrame>, String> {
        let mut latest_output: Option<EncodedFrame> = None;

        match unsafe { self.mft.ProcessInput(0, sample, 0) } {
            Ok(()) => {}
            Err(err) if err.code() == MF_E_NOTACCEPTING => {
                if let Some(frame) = self.pull_output_frame()? {
                    latest_output = Some(frame);
                }
                unsafe { self.mft.ProcessInput(0, sample, 0) }
                    .map_err(|e| format!("IMFTransform::ProcessInput(retry): {e}"))?;
            }
            Err(err) => return Err(format!("IMFTransform::ProcessInput(sync): {err}")),
        }

        for _ in 0..4 {
            match self.pull_output_frame()? {
                Some(frame) => latest_output = Some(frame),
                None => break,
            }
        }

        Ok(latest_output)
    }
}

impl Drop for MediaFoundationH264Encoder {
    fn drop(&mut self) {
        unsafe {
            let _ = self.mft.ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
            let _ = self.mft.ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
        }
        if self.mf_started {
            let _ = unsafe { MFShutdown() };
            self.mf_started = false;
        }
    }
}

impl VideoEncoder for MediaFoundationH264Encoder {
    fn is_hardware(&self) -> bool {
        true
    }

    fn dimensions(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn update_bitrate(&mut self, bitrate_bps: u32) {
        let clamped = bitrate_bps.clamp(200_000, 30_000_000);
        if clamped == self.bitrate_bps {
            return;
        }
        self.bitrate_bps = clamped;
        self.apply_bitrate_live(clamped);
    }

    fn encode_bgra_with_options(
        &mut self,
        bgra: &[u8],
        width: u32,
        height: u32,
        stride: usize,
        timestamp_us: u64,
        options: EncodeOptions,
    ) -> Result<Option<EncodedFrame>, String> {
        ensure_mta_com();
        if width != self.width || height != self.height {
            return Err(format!(
                "Media Foundation dimension mismatch: expected {}x{}, got {}x{}",
                self.width, self.height, width, height
            ));
        }

        if options.force_keyframe {
            if let Some(ref api) = self.codec_api {
                let one = VARIANT::from(1u32);
                unsafe {
                    let _ = api.SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &one);
                }
            }
        }

        let boosted_refine = options.quality_refine && !options.force_keyframe;
        if boosted_refine {
            let refine_bps = self
                .bitrate_bps
                .saturating_mul(2)
                .clamp(2_500_000, 30_000_000);
            self.apply_bitrate_live(refine_bps);
        }

        bgra_to_nv12(
            bgra,
            self.width as usize,
            self.height as usize,
            stride,
            &mut self.nv12_buf,
        );

        let raw_pts_100ns = (timestamp_us as i64).saturating_mul(10);
        let pts_100ns = if raw_pts_100ns > self.last_pts_100ns {
            raw_pts_100ns
        } else {
            self.last_pts_100ns.saturating_add(10_000)
        };
        self.last_pts_100ns = pts_100ns;
        let dur_100ns = 10_000_000i64 / (self.fps.max(1) as i64);

        let sample = self.create_nv12_sample(pts_100ns, dur_100ns)?;
        let res = if self.is_async {
            self.encode_async_mft(&sample)
        } else {
            self.encode_sync_mft(&sample)
        };

        if boosted_refine {
            self.apply_bitrate_live(self.bitrate_bps);
        }

        res
    }
}

#[derive(Debug, Clone)]
struct WinDisplayRecord {
    info: DisplayInfo,
    adapter_idx: u32,
    output_idx: u32,
    rect: RECT,
}

fn enumerate_dxgi_displays() -> Vec<WinDisplayRecord> {
    let mut records = Vec::new();
    let factory: IDXGIFactory1 = match unsafe { CreateDXGIFactory1() } {
        Ok(f) => f,
        Err(_) => return records,
    };

    let mut adapter_idx = 0u32;
    loop {
        let adapter: IDXGIAdapter1 = match unsafe { factory.EnumAdapters1(adapter_idx) } {
            Ok(a) => a,
            Err(e) if e.code() == DXGI_ERROR_NOT_FOUND => break,
            Err(_) => break,
        };

        let mut output_idx = 0u32;
        loop {
            let output = match unsafe { adapter.EnumOutputs(output_idx) } {
                Ok(o) => o,
                Err(e) if e.code() == DXGI_ERROR_NOT_FOUND => break,
                Err(_) => break,
            };

            if let Ok(desc) = unsafe { output.GetDesc() } {
                if desc.AttachedToDesktop.as_bool() {
                    let rect = desc.DesktopCoordinates;
                    let width = (rect.right - rect.left).max(16) as u32;
                    let height = (rect.bottom - rect.top).max(16) as u32;
                    let primary = rect.left == 0 && rect.top == 0;
                    let name_len = desc
                        .DeviceName
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(desc.DeviceName.len());
                    let raw_name = String::from_utf16_lossy(&desc.DeviceName[..name_len]);
                    let display_id = ((adapter_idx + 1) << 16) | (output_idx + 1);
                    records.push(WinDisplayRecord {
                        info: DisplayInfo {
                            id: display_id,
                            index: 0,
                            name: if raw_name.is_empty() {
                                format!("Display {}", records.len() + 1)
                            } else {
                                raw_name
                            },
                            width,
                            height,
                            scale_factor: 1.0,
                            primary,
                        },
                        adapter_idx,
                        output_idx,
                        rect,
                    });
                }
            }
            output_idx += 1;
        }
        adapter_idx += 1;
    }

    records.sort_by(|a, b| {
        b.info
            .primary
            .cmp(&a.info.primary)
            .then_with(|| a.adapter_idx.cmp(&b.adapter_idx))
            .then_with(|| a.output_idx.cmp(&b.output_idx))
    });
    records.truncate(16);
    for (idx, rec) in records.iter_mut().enumerate() {
        rec.info.index = idx as u8;
    }
    records
}

fn classify_system_cursor_shape(
    hcursor: HCURSOR,
    pointer_shape: Option<&DXGI_OUTDUPL_POINTER_SHAPE_INFO>,
) -> CursorShape {
    unsafe {
        if !hcursor.0.is_null() {
            if LoadCursorW(None, IDC_IBEAM).ok() == Some(hcursor) {
                return CursorShape::Ibeam;
            }
            if LoadCursorW(None, IDC_HAND).ok() == Some(hcursor) {
                return CursorShape::PointingHand;
            }
            if LoadCursorW(None, IDC_CROSS).ok() == Some(hcursor) {
                return CursorShape::Crosshair;
            }
            if LoadCursorW(None, IDC_SIZEWE).ok() == Some(hcursor) {
                return CursorShape::ResizeHorizontal;
            }
            if LoadCursorW(None, IDC_SIZENS).ok() == Some(hcursor) {
                return CursorShape::ResizeVertical;
            }
        }
    }

    // Fallback shape heuristic from DXGI pointer bitmap geometry when system cursor handle is custom.
    if let Some(info) = pointer_shape {
        let effective_h = if info.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME.0 as u32 {
            info.Height / 2
        } else {
            info.Height
        };
        if info.Width > 0 && effective_h > 0 {
            let centered_x = (info.HotSpot.x as u32).abs_diff(info.Width / 2) <= 3;
            let centered_y = (info.HotSpot.y as u32).abs_diff(effective_h / 2) <= 3;
            if centered_x && centered_y {
                if effective_h > info.Width.saturating_mul(2) {
                    return CursorShape::Ibeam;
                }
                if info.Width > effective_h.saturating_mul(2) {
                    return CursorShape::ResizeHorizontal;
                }
            }
        }
    }

    CursorShape::Arrow
}

fn query_cursor_shape(
    pointer_shape: Option<&DXGI_OUTDUPL_POINTER_SHAPE_INFO>,
) -> (bool, CursorShape) {
    let mut info = CURSORINFO {
        cbSize: size_of::<CURSORINFO>() as u32,
        ..Default::default()
    };
    if unsafe { GetCursorInfo(&mut info) }.is_ok() {
        let visible = (info.flags.0 & CURSOR_SHOWING.0) != 0;
        let shape = classify_system_cursor_shape(info.hCursor, pointer_shape);
        (visible, shape)
    } else {
        (
            true,
            classify_system_cursor_shape(HCURSOR::default(), pointer_shape),
        )
    }
}

struct WinCaptureConfig {
    display_id: u32,
    width: u32,
    height: u32,
    fps: u32,
    dirty: bool,
}

struct WindowsCaptureStream {
    stop: Arc<AtomicBool>,
    cfg: Arc<Mutex<WinCaptureConfig>>,
    revision: Arc<std::sync::atomic::AtomicU64>,
}

impl CaptureStream for WindowsCaptureStream {
    fn desktop_revision(&self) -> Option<Arc<std::sync::atomic::AtomicU64>> {
        Some(Arc::clone(&self.revision))
    }

    fn reconfigure(
        &mut self,
        display_id: u32,
        width: u32,
        height: u32,
        fps: u32,
        _local_cursor: bool,
    ) -> Result<(), String> {
        let mut g = self.cfg.lock().unwrap_or_else(|e| e.into_inner());
        g.display_id = display_id;
        g.width = (width & !1).max(16);
        g.height = (height & !1).max(16);
        g.fps = fps.clamp(1, 60);
        g.dirty = true;
        Ok(())
    }
}

impl Drop for WindowsCaptureStream {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

fn dxgi_rotation_to_display_rotation(
    dup_rot: DXGI_MODE_ROTATION,
    out_rot: DXGI_MODE_ROTATION,
) -> DisplayRotation {
    let effective = if dup_rot != DXGI_MODE_ROTATION_UNSPECIFIED {
        dup_rot
    } else {
        out_rot
    };
    match effective {
        DXGI_MODE_ROTATION_ROTATE90 => DisplayRotation::Rotate90,
        DXGI_MODE_ROTATION_ROTATE180 => DisplayRotation::Rotate180,
        DXGI_MODE_ROTATION_ROTATE270 => DisplayRotation::Rotate270,
        DXGI_MODE_ROTATION_IDENTITY | DXGI_MODE_ROTATION_UNSPECIFIED => DisplayRotation::Identity,
        _ => DisplayRotation::Identity,
    }
}

fn utf16_prefix(slice: &[u16]) -> &[u16] {
    let len = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    &slice[..len]
}

fn query_display_sdr_white_scale(device_name: &[u16; 32]) -> f32 {
    let target_name = utf16_prefix(device_name);
    if target_name.is_empty() {
        return DEFAULT_HDR_SDR_WHITE_SCALE;
    }

    let mut path_count: u32 = 0;
    let mut mode_count: u32 = 0;
    if unsafe {
        GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count)
    } != ERROR_SUCCESS
        || path_count == 0
    {
        return DEFAULT_HDR_SDR_WHITE_SCALE;
    }

    let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); path_count as usize];
    let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); mode_count as usize];
    if unsafe {
        QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS,
            &mut path_count,
            paths.as_mut_ptr(),
            &mut mode_count,
            modes.as_mut_ptr(),
            None,
        )
    } != ERROR_SUCCESS
    {
        return DEFAULT_HDR_SDR_WHITE_SCALE;
    }

    for path in &paths[..(path_count as usize).min(paths.len())] {
        let mut src_name = DISPLAYCONFIG_SOURCE_DEVICE_NAME {
            header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
                size: size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32,
                adapterId: path.sourceInfo.adapterId,
                id: path.sourceInfo.id,
            },
            viewGdiDeviceName: [0u16; 32],
        };
        if unsafe { DisplayConfigGetDeviceInfo(&mut src_name.header) } != ERROR_SUCCESS.0 as i32 {
            continue;
        }
        if utf16_prefix(&src_name.viewGdiDeviceName) != target_name {
            continue;
        }

        let mut white = DISPLAYCONFIG_SDR_WHITE_LEVEL {
            header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL,
                size: size_of::<DISPLAYCONFIG_SDR_WHITE_LEVEL>() as u32,
                adapterId: path.targetInfo.adapterId,
                id: path.targetInfo.id,
            },
            SDRWhiteLevel: 0,
        };
        if unsafe { DisplayConfigGetDeviceInfo(&mut white.header) } == ERROR_SUCCESS.0 as i32
            && white.SDRWhiteLevel > 0
        {
            return sdr_white_scale_from_display_config(white.SDRWhiteLevel);
        }
    }

    DEFAULT_HDR_SDR_WHITE_SCALE
}

struct DxgiCaptureOutcome {
    frame: Option<Arc<CapturedFrame>>,
    cursor: Option<(f64, f64, bool, CursorShape)>,
}

struct DxgiDupSession {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    duplication: IDXGIOutputDuplication,
    output6: Option<IDXGIOutput6>,
    display_rect: RECT,
    device_name: [u16; 32],
    rotation: DisplayRotation,
    color_space: DXGI_COLOR_SPACE_TYPE,
    sdr_white_scale: f32,
    sdr_white_checked_at: Instant,
    staging: Option<ID3D11Texture2D>,
    staging_w: u32,
    staging_h: u32,
    staging_format: DXGI_FORMAT,
    convert_buf: Vec<u8>,
    rotate_buf: Vec<u8>,
    dirty_rects_buf: Vec<RECT>,
    pointer_shape_buf: Vec<u8>,
    last_pointer_shape: CursorShape,
    captured_first_frame: bool,
    initial_empty_skips: u8,
}

#[derive(Debug)]
enum OpenError {
    DesktopUnavailable,
    Other(String),
}

impl From<String> for OpenError {
    fn from(message: String) -> Self {
        Self::Other(message)
    }
}

fn desktop_unavailable(hr: windows::core::HRESULT) -> bool {
    hr == windows::Win32::Foundation::E_ACCESSDENIED
        || hr == windows::Win32::Graphics::Dxgi::DXGI_ERROR_SESSION_DISCONNECTED
}

impl OpenError {
    fn duplication(err: windows::core::Error) -> Self {
        if desktop_unavailable(err.code()) {
            Self::DesktopUnavailable
        } else {
            Self::Other(format!("DXGI output duplication: {err}"))
        }
    }
}

impl DxgiDupSession {
    fn open(display_id: u32) -> Result<Self, OpenError> {
        // IDXGIOutput5::DuplicateOutput1 requires Per-Monitor DPI awareness on the calling thread.
        let _ = unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };

        let displays = enumerate_dxgi_displays();
        let target = displays
            .iter()
            .find(|d| d.info.id == display_id)
            .or_else(|| displays.first())
            .ok_or_else(|| "No active DXGI displays found".to_string())?;

        let factory: IDXGIFactory1 =
            unsafe { CreateDXGIFactory1() }.map_err(|e| format!("CreateDXGIFactory1: {e}"))?;
        let adapter: IDXGIAdapter1 = unsafe { factory.EnumAdapters1(target.adapter_idx) }
            .map_err(|e| format!("EnumAdapters1: {e}"))?;
        let output = unsafe { adapter.EnumOutputs(target.output_idx) }
            .map_err(|e| format!("EnumOutputs: {e}"))?;

        let output6: Option<IDXGIOutput6> = output.cast::<IDXGIOutput6>().ok();
        let (device_name, display_rect, output_rotation, color_space) =
            if let Some(ref o6) = output6 {
                if let Ok(desc1) = unsafe { o6.GetDesc1() } {
                    (
                        desc1.DeviceName,
                        desc1.DesktopCoordinates,
                        desc1.Rotation,
                        desc1.ColorSpace,
                    )
                } else {
                    let desc = unsafe { output.GetDesc() }
                        .map_err(|e| format!("IDXGIOutput::GetDesc: {e}"))?;
                    (
                        desc.DeviceName,
                        desc.DesktopCoordinates,
                        desc.Rotation,
                        DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709,
                    )
                }
            } else {
                let desc = unsafe { output.GetDesc() }
                    .map_err(|e| format!("IDXGIOutput::GetDesc: {e}"))?;
                (
                    desc.DeviceName,
                    desc.DesktopCoordinates,
                    desc.Rotation,
                    DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709,
                )
            };

        let dxgi_adapter: IDXGIAdapter = adapter
            .cast()
            .map_err(|e| format!("cast IDXGIAdapter: {e}"))?;
        let feature_levels = [D3D_FEATURE_LEVEL_11_0];
        let mut device: Option<ID3D11Device> = None;
        let mut context: Option<ID3D11DeviceContext> = None;
        unsafe {
            D3D11CreateDevice(
                &dxgi_adapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                None,
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                Some(&feature_levels),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
            .map_err(|e| format!("D3D11CreateDevice: {e}"))?;
        }
        let device = device.ok_or_else(|| "D3D11CreateDevice returned null device".to_string())?;
        let context =
            context.ok_or_else(|| "D3D11CreateDevice returned null context".to_string())?;

        // Prefer IDXGIOutput5::DuplicateOutput1 supporting HDR (FP16 scRGB / 10-bit PQ) and SDR
        // BGRA8 so Windows 11 HDR monitors capture cleanly without black frames or clipped white
        // highlights, falling back cleanly to SDR DuplicateOutput1 / IDXGIOutput1::DuplicateOutput.
        let duplication = if let Ok(output5) = output.cast::<IDXGIOutput5>() {
            let hdr_formats = [
                DXGI_FORMAT_R16G16B16A16_FLOAT,
                DXGI_FORMAT_R10G10B10A2_UNORM,
                DXGI_FORMAT_B8G8R8A8_UNORM,
            ];
            let fp16_and_sdr = [DXGI_FORMAT_R16G16B16A16_FLOAT, DXGI_FORMAT_B8G8R8A8_UNORM];
            let sdr_only = [DXGI_FORMAT_B8G8R8A8_UNORM];
            unsafe { output5.DuplicateOutput1(&device, 0, &hdr_formats) }
                .or_else(|_| unsafe { output5.DuplicateOutput1(&device, 0, &fp16_and_sdr) })
                .or_else(|_| unsafe { output5.DuplicateOutput1(&device, 0, &sdr_only) })
                .or_else(|_| {
                    let output1: IDXGIOutput1 = output.cast()?;
                    unsafe { output1.DuplicateOutput(&device) }
                })
                .map_err(OpenError::duplication)?
        } else {
            let output1: IDXGIOutput1 = output
                .cast()
                .map_err(|e| format!("cast IDXGIOutput1: {e}"))?;
            unsafe { output1.DuplicateOutput(&device) }.map_err(OpenError::duplication)?
        };

        let dup_desc = unsafe { duplication.GetDesc() };
        let rotation = dxgi_rotation_to_display_rotation(dup_desc.Rotation, output_rotation);
        let sdr_white_scale = query_display_sdr_white_scale(&device_name);

        Ok(Self {
            device,
            context,
            duplication,
            output6,
            display_rect,
            device_name,
            rotation,
            color_space,
            sdr_white_scale,
            sdr_white_checked_at: Instant::now(),
            staging: None,
            staging_w: 0,
            staging_h: 0,
            staging_format: DXGI_FORMAT_UNKNOWN,
            convert_buf: Vec::new(),
            rotate_buf: Vec::new(),
            dirty_rects_buf: Vec::new(),
            pointer_shape_buf: Vec::new(),
            last_pointer_shape: CursorShape::Arrow,
            captured_first_frame: false,
            initial_empty_skips: 0,
        })
    }

    fn refresh_hdr_metadata_if_needed(&mut self, force: bool) {
        if !force && self.sdr_white_checked_at.elapsed() < Duration::from_secs(2) {
            return;
        }
        if let Some(ref o6) = self.output6 {
            if let Ok(desc1) = unsafe { o6.GetDesc1() } {
                self.color_space = desc1.ColorSpace;
            }
        }
        self.sdr_white_scale = query_display_sdr_white_scale(&self.device_name);
        self.sdr_white_checked_at = Instant::now();
    }

    fn ensure_staging(&mut self, src: &ID3D11Texture2D) -> Result<ID3D11Texture2D, String> {
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe { src.GetDesc(&mut desc) };
        if let Some(ref existing) = self.staging {
            if self.staging_w == desc.Width
                && self.staging_h == desc.Height
                && self.staging_format == desc.Format
            {
                return Ok(existing.clone());
            }
        }
        desc.Usage = D3D11_USAGE_STAGING;
        desc.BindFlags = 0;
        desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        desc.MiscFlags = 0;
        desc.MipLevels = 1;
        desc.ArraySize = 1;

        let mut tex: Option<ID3D11Texture2D> = None;
        unsafe {
            self.device
                .CreateTexture2D(&desc, None, Some(&mut tex))
                .map_err(|e| format!("CreateTexture2D staging: {e}"))?;
        }
        let tex = tex.ok_or_else(|| "CreateTexture2D returned null".to_string())?;
        self.staging_w = desc.Width;
        self.staging_h = desc.Height;
        self.staging_format = desc.Format;
        self.staging = Some(tex.clone());
        Ok(tex)
    }

    fn has_dirty_rects(&mut self, frame_info: &DXGI_OUTDUPL_FRAME_INFO) -> bool {
        if frame_info.TotalMetadataBufferSize == 0 {
            return frame_info.AccumulatedFrames > 0 || frame_info.LastPresentTime != 0;
        }
        let needed_rects =
            ((frame_info.TotalMetadataBufferSize as usize) / size_of::<RECT>()).max(1);
        if self.dirty_rects_buf.len() < needed_rects {
            self.dirty_rects_buf.resize(needed_rects, RECT::default());
        }
        let buf_bytes = (self.dirty_rects_buf.len() * size_of::<RECT>()) as u32;
        let mut req_bytes: u32 = 0;
        if unsafe {
            self.duplication.GetFrameDirtyRects(
                buf_bytes,
                self.dirty_rects_buf.as_mut_ptr(),
                &mut req_bytes,
            )
        }
        .is_ok()
        {
            let count = (req_bytes as usize) / size_of::<RECT>();
            if count > 0 {
                return self.dirty_rects_buf[..count]
                    .iter()
                    .any(|r| r.right > r.left && r.bottom > r.top);
            }
            return frame_info.AccumulatedFrames > 0;
        }
        frame_info.AccumulatedFrames > 0 || frame_info.LastPresentTime != 0
    }

    fn extract_pointer_update(
        &mut self,
        frame_info: &DXGI_OUTDUPL_FRAME_INFO,
    ) -> Option<(f64, f64, bool, CursorShape)> {
        if frame_info.LastMouseUpdateTime == 0 {
            return None;
        }

        let mut shape_info_opt: Option<DXGI_OUTDUPL_POINTER_SHAPE_INFO> = None;
        if frame_info.PointerShapeBufferSize > 0 {
            let need = frame_info.PointerShapeBufferSize as usize;
            if self.pointer_shape_buf.len() < need {
                self.pointer_shape_buf.resize(need, 0);
            }
            let mut req: u32 = 0;
            let mut shape_info = DXGI_OUTDUPL_POINTER_SHAPE_INFO::default();
            if unsafe {
                self.duplication.GetFramePointerShape(
                    self.pointer_shape_buf.len() as u32,
                    self.pointer_shape_buf.as_mut_ptr().cast::<c_void>(),
                    &mut req,
                    &mut shape_info,
                )
            }
            .is_ok()
            {
                shape_info_opt = Some(shape_info);
            }
        }

        let (sys_visible, shape) = query_cursor_shape(shape_info_opt.as_ref());
        self.last_pointer_shape = shape;

        let disp_w = (self.display_rect.right - self.display_rect.left).max(1) as f64;
        let disp_h = (self.display_rect.bottom - self.display_rect.top).max(1) as f64;
        let visible = frame_info.PointerPosition.Visible.as_bool() && sys_visible;
        let nx = (frame_info.PointerPosition.Position.x as f64 / disp_w).clamp(0.0, 1.0);
        let ny = (frame_info.PointerPosition.Position.y as f64 / disp_h).clamp(0.0, 1.0);
        Some((nx, ny, visible, self.last_pointer_shape))
    }

    fn capture_once(
        &mut self,
        timeout_ms: u32,
        target_w: u32,
        target_h: u32,
        ts_us: u64,
        next_due: Instant,
    ) -> Result<DxgiCaptureOutcome, windows::core::Error> {
        let mut frame_info = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut resource: Option<IDXGIResource> = None;
        let hr = unsafe {
            self.duplication
                .AcquireNextFrame(timeout_ms, &mut frame_info, &mut resource)
        };
        if let Err(err) = hr {
            if err.code() == DXGI_ERROR_WAIT_TIMEOUT {
                return Ok(DxgiCaptureOutcome {
                    frame: None,
                    cursor: None,
                });
            }
            return Err(err);
        }

        // Always release the DXGI frame before returning.
        struct ReleaseGuard(IDXGIOutputDuplication);
        impl Drop for ReleaseGuard {
            fn drop(&mut self) {
                let _ = unsafe { self.0.ReleaseFrame() };
            }
        }
        let _guard = ReleaseGuard(self.duplication.clone());

        // Extract pointer position + shape unconditionally (low-cost metadata).
        let cursor = self.extract_pointer_update(&frame_info);

        // Gate GPU CopyResource / CPU Map / SIMD resize on `next_due` BEFORE touching pixels!
        if self.captured_first_frame && Instant::now() < next_due {
            return Ok(DxgiCaptureOutcome {
                frame: None,
                cursor,
            });
        }

        // Immediately after DuplicateOutput1 opens, pointer-only acquisitions can arrive with
        // `LastPresentTime == 0 && AccumulatedFrames == 0` before DWM populates the desktop
        // texture (which would otherwise capture an all-black initial frame). Skip up to 8 empty
        // acquisitions while waiting for the first real desktop present.
        if !self.captured_first_frame
            && frame_info.LastPresentTime == 0
            && frame_info.AccumulatedFrames == 0
            && self.initial_empty_skips < 8
        {
            self.initial_empty_skips += 1;
            return Ok(DxgiCaptureOutcome {
                frame: None,
                cursor,
            });
        }

        // Skip pointer-only or non-dirty updates without touching GPU textures.
        let has_pixel_update = !self.captured_first_frame
            || frame_info.AccumulatedFrames > 0
            || (frame_info.LastPresentTime != 0 && self.has_dirty_rects(&frame_info));
        if !has_pixel_update {
            return Ok(DxgiCaptureOutcome {
                frame: None,
                cursor,
            });
        }

        let Some(res) = resource else {
            return Ok(DxgiCaptureOutcome {
                frame: None,
                cursor,
            });
        };
        let src_tex: ID3D11Texture2D = res.cast()?;
        let prev_format = self.staging_format;
        let staging = match self.ensure_staging(&src_tex) {
            Ok(t) => t,
            Err(_) => {
                return Ok(DxgiCaptureOutcome {
                    frame: None,
                    cursor,
                })
            }
        };
        let src_w = self.staging_w;
        let src_h = self.staging_h;
        let src_format = self.staging_format;
        let format_changed = prev_format != DXGI_FORMAT_UNKNOWN && prev_format != src_format;
        let disp_w = (self.display_rect.right - self.display_rect.left).max(1) as u32;
        let disp_h = (self.display_rect.bottom - self.display_rect.top).max(1) as u32;
        let eff_rotation = self
            .rotation
            .effective_for_surface(src_w, src_h, disp_w, disp_h);

        unsafe { self.context.CopyResource(&staging, &src_tex) };
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        unsafe {
            self.context
                .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
        }
        let row_pitch = mapped.RowPitch as usize;
        let byte_len = row_pitch.saturating_mul(src_h as usize);
        if mapped.pData.is_null() || byte_len == 0 {
            unsafe { self.context.Unmap(&staging, 0) };
            return Ok(DxgiCaptureOutcome {
                frame: None,
                cursor,
            });
        }

        // Process the mapped staging surface and ALWAYS unmap before returning.
        let resized_opt: Option<(Vec<u8>, usize)> = if matches!(
            src_format,
            DXGI_FORMAT_B8G8R8A8_UNORM | DXGI_FORMAT_B8G8R8A8_UNORM_SRGB
        ) {
            // Zero-overhead SDR BGRA8 fast path.
            let raw_slice =
                unsafe { std::slice::from_raw_parts(mapped.pData as *const u8, byte_len) };
            if eff_rotation == DisplayRotation::Identity {
                let res =
                    resize_bgra_if_needed(raw_slice, src_w, src_h, row_pitch, target_w, target_h);
                unsafe { self.context.Unmap(&staging, 0) };
                Some(res)
            } else {
                let (rot_w, rot_h, rot_stride) = rotate_bgra_into(
                    raw_slice,
                    src_w,
                    src_h,
                    row_pitch,
                    eff_rotation,
                    &mut self.rotate_buf,
                );
                unsafe { self.context.Unmap(&staging, 0) };
                Some(resize_bgra_if_needed(
                    &self.rotate_buf,
                    rot_w,
                    rot_h,
                    rot_stride,
                    target_w,
                    target_h,
                ))
            }
        } else {
            let converted_stride: Option<usize> = {
                let raw_slice =
                    unsafe { std::slice::from_raw_parts(mapped.pData as *const u8, byte_len) };
                match src_format {
                    DXGI_FORMAT_R16G16B16A16_FLOAT => {
                        self.refresh_hdr_metadata_if_needed(format_changed);
                        Some(scrgb_f16_to_sdr_bgra(
                            raw_slice,
                            src_w,
                            src_h,
                            row_pitch,
                            self.sdr_white_scale,
                            &mut self.convert_buf,
                        ))
                    }
                    DXGI_FORMAT_R10G10B10A2_UNORM => {
                        self.refresh_hdr_metadata_if_needed(format_changed);
                        let is_pq = self.color_space == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020
                            || self.color_space == DXGI_COLOR_SPACE_RGB_STUDIO_G2084_NONE_P2020;
                        if is_pq {
                            let sdr_white_nits = self.sdr_white_scale * SCRGB_REFERENCE_WHITE_NITS;
                            let studio =
                                self.color_space == DXGI_COLOR_SPACE_RGB_STUDIO_G2084_NONE_P2020;
                            Some(rgb10a2_pq_to_sdr_bgra(
                                raw_slice,
                                src_w,
                                src_h,
                                row_pitch,
                                sdr_white_nits,
                                studio,
                                &mut self.convert_buf,
                            ))
                        } else {
                            Some(rgb10a2_sdr_to_bgra(
                                raw_slice,
                                src_w,
                                src_h,
                                row_pitch,
                                &mut self.convert_buf,
                            ))
                        }
                    }
                    DXGI_FORMAT_R8G8B8A8_UNORM | DXGI_FORMAT_R8G8B8A8_UNORM_SRGB => Some(
                        rgba8_to_bgra8(raw_slice, src_w, src_h, row_pitch, &mut self.convert_buf),
                    ),
                    _ => None,
                }
            };
            unsafe { self.context.Unmap(&staging, 0) };

            converted_stride.map(|conv_stride| {
                if eff_rotation == DisplayRotation::Identity {
                    resize_bgra_if_needed(
                        &self.convert_buf,
                        src_w,
                        src_h,
                        conv_stride,
                        target_w,
                        target_h,
                    )
                } else {
                    let (rot_w, rot_h, rot_stride) = rotate_bgra_into(
                        &self.convert_buf,
                        src_w,
                        src_h,
                        conv_stride,
                        eff_rotation,
                        &mut self.rotate_buf,
                    );
                    resize_bgra_if_needed(
                        &self.rotate_buf,
                        rot_w,
                        rot_h,
                        rot_stride,
                        target_w,
                        target_h,
                    )
                }
            })
        };

        let Some((resized, stride)) = resized_opt else {
            return Ok(DxgiCaptureOutcome {
                frame: None,
                cursor,
            });
        };

        self.captured_first_frame = true;

        // DXGI Desktop Duplication does not composite the hardware cursor into the frame;
        // emit `cursor_included = false` alongside `cursor.state` for zero-latency local cursor rendering.
        let frame = CapturedFrame::from_bgra(
            resized,
            target_w,
            target_h,
            stride,
            ts_us,
            false,
            Some(true),
        );
        Ok(DxgiCaptureOutcome {
            frame: Some(frame),
            cursor,
        })
    }
}

fn is_process_token_elevated(process_handle: HANDLE) -> Option<bool> {
    let mut token = HANDLE::default();
    unsafe {
        if OpenProcessToken(process_handle, TOKEN_QUERY, &mut token).is_err() {
            return None;
        }
    }
    let mut elevation = TOKEN_ELEVATION::default();
    let mut ret_len = 0u32;
    let res = unsafe {
        GetTokenInformation(
            token,
            TokenElevation,
            Some((&mut elevation as *mut TOKEN_ELEVATION).cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        )
    };
    let _ = unsafe { CloseHandle(token) };
    res.ok().map(|_| elevation.TokenIsElevated != 0)
}

fn is_foreground_uipi_blocked(self_elevated: bool) -> bool {
    if self_elevated {
        return false;
    }
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return false;
    }
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if pid == 0 {
        return false;
    }
    match unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) } {
        Ok(proc_handle) => {
            let elevated = is_process_token_elevated(proc_handle).unwrap_or(false);
            let _ = unsafe { CloseHandle(proc_handle) };
            elevated
        }
        Err(err) => err.code() == ERROR_ACCESS_DENIED.to_hresult(),
    }
}

fn display_rect_for(display_id: u32) -> RECT {
    let displays = enumerate_dxgi_displays();
    displays
        .iter()
        .find(|d| d.info.id == display_id)
        .or_else(|| displays.first())
        .map(|d| d.rect)
        .unwrap_or_else(|| {
            let left = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
            let top = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
            let width = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) }.max(1);
            let height = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) }.max(1);
            RECT {
                left,
                top,
                right: left.saturating_add(width),
                bottom: top.saturating_add(height),
            }
        })
}

fn to_virtual_desktop_abs(px: i32, py: i32) -> (i32, i32) {
    let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
    let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
    let vw = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) }.max(2);
    let vh = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) }.max(2);
    let ax = (((px - vx) as i64 * 65535) / (vw - 1) as i64).clamp(0, 65535) as i32;
    let ay = (((py - vy) as i64 * 65535) / (vh - 1) as i64).clamp(0, 65535) as i32;
    (ax, ay)
}

fn mouse_input(
    dx: i32,
    dy: i32,
    mouse_data: u32,
    flags: windows::Win32::UI::Input::KeyboardAndMouse::MOUSE_EVENT_FLAGS,
) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: mouse_data,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn key_input(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn win_key_event_to_input(ev: WinKeyEvent) -> INPUT {
    let scan = unsafe { MapVirtualKeyW(ev.spec.vk as u32, MAPVK_VK_TO_VSC) } as u16;
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if ev.spec.extended {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if ev.is_up {
        flags |= KEYEVENTF_KEYUP;
    }
    key_input(ev.spec.vk, scan, flags)
}

fn send_inputs(inputs: &[INPUT]) -> bool {
    // Recheck immediately before dispatch, including key/button releases.
    if inputs.is_empty() {
        return true;
    }
    if !desktop::default_is_input() {
        return false;
    }
    unsafe {
        SendInput(inputs, size_of::<INPUT>() as i32);
    }
    true
}

/// Production Windows native backend.
pub struct WindowsBackend {
    self_elevated: bool,
    hardware_encoder_available: bool,
    input_tracker: Arc<Mutex<WindowsInputTracker>>,
    pending_default_releases: Arc<Mutex<Vec<INPUT>>>,
    secure_bridge: Arc<secure_desktop::client::SecureBridgeHub>,
}

impl WindowsBackend {
    pub fn new() -> Self {
        let _ =
            unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        let self_elevated =
            is_process_token_elevated(unsafe { GetCurrentProcess() }).unwrap_or(false);
        let hardware_encoder_available = MediaFoundationH264Encoder::probe_hardware_available();
        Self {
            self_elevated,
            hardware_encoder_available,
            input_tracker: Arc::new(Mutex::new(WindowsInputTracker::new())),
            pending_default_releases: Arc::new(Mutex::new(Vec::new())),
            secure_bridge: Arc::new(secure_desktop::client::SecureBridgeHub::new()),
        }
    }

    fn flush_pending_default_releases_arc(pending: &Arc<Mutex<Vec<INPUT>>>) {
        if !desktop::default_is_input() {
            return;
        }
        let batch = {
            let mut guard = pending.lock().unwrap_or_else(|e| e.into_inner());
            if guard.is_empty() {
                return;
            }
            std::mem::take(&mut *guard)
        };
        if !send_inputs(&batch) {
            // Desktop switched away right before SendInput; preserve for next Default return.
            let mut guard = pending.lock().unwrap_or_else(|e| e.into_inner());
            let mut combined = batch;
            combined.extend(guard.drain(..));
            *guard = combined;
        }
    }

    fn flush_pending_default_releases(&self) {
        Self::flush_pending_default_releases_arc(&self.pending_default_releases);
    }

    fn release_tracked_inputs_arc(
        input_tracker: &Arc<Mutex<WindowsInputTracker>>,
        pending: &Arc<Mutex<Vec<INPUT>>>,
    ) {
        let plan = input_tracker
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .release_all();
        if !plan.is_empty() {
            let mut batch = Vec::with_capacity(plan.key_ups.len() + plan.mouse_ups.len());
            for ev in plan.key_ups {
                batch.push(win_key_event_to_input(ev));
            }
            for button in plan.mouse_ups {
                let up_flag = match button {
                    MouseButton::Left => MOUSEEVENTF_LEFTUP,
                    MouseButton::Right => MOUSEEVENTF_RIGHTUP,
                    MouseButton::Middle => MOUSEEVENTF_MIDDLEUP,
                };
                batch.push(mouse_input(0, 0, 0, up_flag));
            }
            let mut guard = pending.lock().unwrap_or_else(|e| e.into_inner());
            guard.extend(batch);
        }
        Self::flush_pending_default_releases_arc(pending);
    }

    fn release_tracked_inputs(&self) {
        Self::release_tracked_inputs_arc(&self.input_tracker, &self.pending_default_releases);
    }
}

impl Drop for WindowsBackend {
    fn drop(&mut self) {
        self.release_tracked_inputs();
    }
}

impl PlatformBackend for WindowsBackend {
    fn wait_for_desktop_frame(&self) -> bool {
        true
    }

    fn platform_name(&self) -> &'static str {
        "win32"
    }

    fn hardware_encoder_available(&self) -> bool {
        self.hardware_encoder_available
    }

    fn probe_permissions(&self) -> PermissionsState {
        PermissionsState {
            screen_recording: true,
            accessibility: true,
        }
    }

    fn request_permission(&self, _permission: PermissionKind) -> (bool, PermissionsState) {
        (true, self.probe_permissions())
    }

    fn list_displays(&self) -> Vec<DisplayInfo> {
        enumerate_dxgi_displays()
            .into_iter()
            .map(|r| r.info)
            .collect()
    }

    fn create_h264_encoder(
        &self,
        width: u32,
        height: u32,
        fps: u32,
        bitrate_bps: u32,
        _async_output_tx: Option<mpsc::UnboundedSender<AsyncEncodedOutput>>,
    ) -> Option<Box<dyn VideoEncoder>> {
        if !self.hardware_encoder_available {
            return None;
        }
        MediaFoundationH264Encoder::new(width, height, fps, bitrate_bps)
            .map(|enc| Box::new(enc) as Box<dyn VideoEncoder>)
    }

    fn start_capture(
        &self,
        display_id: u32,
        width: u32,
        height: u32,
        fps: u32,
        _local_cursor: bool,
    ) -> Result<(Box<dyn CaptureStream>, mpsc::Receiver<CaptureEvent>), String> {
        let stop = Arc::new(AtomicBool::new(false));
        let cfg = Arc::new(Mutex::new(WinCaptureConfig {
            display_id,
            width: (width & !1).max(16),
            height: (height & !1).max(16),
            fps: fps.clamp(1, 60),
            dirty: false,
        }));
        let (tx, rx) = mpsc::channel(4);

        let stop_bg = Arc::clone(&stop);
        let cfg_bg = Arc::clone(&cfg);
        let secure_bridge_bg = Arc::clone(&self.secure_bridge);
        let input_tracker_bg = Arc::clone(&self.input_tracker);
        let pending_releases_bg = Arc::clone(&self.pending_default_releases);
        let mut desktop = desktop::DesktopStream::default();
        let revision = Arc::clone(&desktop.revision);
        std::thread::Builder::new()
            .name("kettu-rd-dxgi".into())
            .spawn(move || {
                let _ = unsafe {
                    SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
                };
                let start = Instant::now();
                let mut current_display = display_id;
                let mut last_open_err_log: Option<Instant> = None;
                let mut dup: Option<DxgiDupSession> = None;
                let mut next_due = Instant::now();
                let mut last_sent_cursor: Option<(i32, i32, bool, CursorShape)> = None;

                let emit_cursor_if_changed =
                    |tx: &mpsc::Sender<CaptureEvent>,
                     last: &mut Option<(i32, i32, bool, CursorShape)>,
                     x: f64,
                     y: f64,
                     visible: bool,
                     shape: CursorShape| {
                        let qx = (x * 10_000.0).round() as i32;
                        let qy = (y * 10_000.0).round() as i32;
                        let key = (qx, qy, visible, shape);
                        if *last != Some(key)
                            && tx
                                .try_send(CaptureEvent::CursorState {
                                    x,
                                    y,
                                    visible,
                                    shape,
                                })
                                .is_ok()
                        {
                            *last = Some(key);
                        }
                    };

                while !stop_bg.load(Ordering::Relaxed) && !tx.is_closed() {
                    let (did, tw, th, fps_now, needs_reopen) = {
                        let mut g = cfg_bg.lock().unwrap_or_else(|e| e.into_inner());
                        let reopen = g.dirty && g.display_id != current_display;
                        g.dirty = false;
                        (g.display_id, g.width, g.height, g.fps, reopen)
                    };
                    // Check only our own desktop. Avoid repeatedly constructing
                    // a D3D device while Windows is showing another desktop.
                    if !desktop::default_is_input() {
                        dup = None;
                        last_sent_cursor = None;
                        // Drain any Default-desktop held keys/buttons into
                        // `pending_default_releases` immediately on transition so they are
                        // always released once Windows returns to Default.
                        WindowsBackend::release_tracked_inputs_arc(
                            &input_tracker_bg,
                            &pending_releases_bg,
                        );
                        // Only engage the privileged bridge when WTS positively confirms the
                        // session is locked; unlocked secure desktops (such as UAC prompts)
                        // always fall back to the unprivileged waiting screen.
                        if !desktop::is_session_locked() {
                            if !desktop.unavailable(
                                &tx,
                                tw,
                                th,
                                start.elapsed().as_micros() as u64,
                            ) {
                                break;
                            }
                            std::thread::sleep(desktop::RETRY);
                            continue;
                        }
                        let mut emit_bridge_cursor = |x, y, vis, shape| {
                            emit_cursor_if_changed(&tx, &mut last_sent_cursor, x, y, vis, shape);
                        };
                        match secure_bridge_bg.run_subscriber(
                            &stop_bg,
                            &tx,
                            &mut desktop,
                            &cfg_bg,
                            start,
                            did,
                            tw,
                            th,
                            fps_now,
                            &mut emit_bridge_cursor,
                        ) {
                            secure_desktop::client::BridgeOutcome::Stopped => break,
                            secure_desktop::client::BridgeOutcome::ReturnedToDefault => {
                                desktop.force_reliable_next_frame();
                                WindowsBackend::flush_pending_default_releases_arc(
                                    &pending_releases_bg,
                                );
                                continue;
                            }
                            secure_desktop::client::BridgeOutcome::Disconnected => {
                                desktop.force_reliable_next_frame();
                                std::thread::sleep(desktop::RETRY);
                                continue;
                            }
                            secure_desktop::client::BridgeOutcome::Unavailable => {
                                if !desktop.unavailable(
                                    &tx,
                                    tw,
                                    th,
                                    start.elapsed().as_micros() as u64,
                                ) {
                                    break;
                                }
                                std::thread::sleep(desktop::RETRY);
                                continue;
                            }
                        }
                    }
                    WindowsBackend::flush_pending_default_releases_arc(&pending_releases_bg);
                    if needs_reopen || dup.is_none() {
                        current_display = did;
                        dup = match DxgiDupSession::open(current_display) {
                            Ok(s) => Some(s),
                            Err(OpenError::DesktopUnavailable) => {
                                last_sent_cursor = None;
                                if !desktop.unavailable(
                                    &tx,
                                    tw,
                                    th,
                                    start.elapsed().as_micros() as u64,
                                ) {
                                    break;
                                }
                                None
                            }
                            Err(OpenError::Other(err)) => {
                                if last_open_err_log
                                    .map(|t| t.elapsed() >= Duration::from_secs(5))
                                    .unwrap_or(true)
                                {
                                    eprintln!("[kettu-remote-desktop] DXGI reopen failed: {err}");
                                    last_open_err_log = Some(Instant::now());
                                }
                                None
                            }
                        };
                        next_due = Instant::now();
                        if dup.is_none() {
                            std::thread::sleep(desktop::RETRY);
                            continue;
                        }
                    }

                    let frame_interval = Duration::from_micros(1_000_000 / fps_now.max(1) as u64);

                    // Wait until `next_due` in small slices so DWM coalesces GPU dirty rects
                    // without touching pixels while keeping pointer position/shape updates responsive.
                    while !stop_bg.load(Ordering::Relaxed) {
                        let now = Instant::now();
                        if now >= next_due {
                            break;
                        }
                        if let Some(ref session) = dup {
                            let mut pt = POINT::default();
                            if desktop.streaming() && unsafe { GetCursorPos(&mut pt) }.is_ok() {
                                let rect = session.display_rect;
                                let w = (rect.right - rect.left).max(1) as f64;
                                let h = (rect.bottom - rect.top).max(1) as f64;
                                let nx = ((pt.x - rect.left) as f64 / w).clamp(0.0, 1.0);
                                let ny = ((pt.y - rect.top) as f64 / h).clamp(0.0, 1.0);
                                let (vis, shape) = query_cursor_shape(None);
                                emit_cursor_if_changed(
                                    &tx,
                                    &mut last_sent_cursor,
                                    nx,
                                    ny,
                                    vis,
                                    shape,
                                );
                            }
                        }
                        let rem = next_due.saturating_duration_since(now);
                        std::thread::sleep(rem.min(Duration::from_millis(6)));
                    }

                    if stop_bg.load(Ordering::Relaxed) {
                        break;
                    }

                    let timeout_ms = (1000 / fps_now.max(1)).clamp(8, 50);
                    let ts_us = start.elapsed().as_micros() as u64;
                    if let Some(ref mut session) = dup {
                        match session.capture_once(timeout_ms, tw, th, ts_us, next_due) {
                            Ok(_) if !desktop::default_is_input() => {
                                // A desktop switch raced AcquireNextFrame. Discard
                                // the acquisition, including its cursor metadata.
                                dup = None;
                                last_sent_cursor = None;
                                if !desktop.unavailable(&tx, tw, th, ts_us) {
                                    break;
                                }
                                std::thread::sleep(desktop::RETRY);
                            }
                            Ok(outcome) => {
                                if let Some(frame) = outcome.frame {
                                    let now = Instant::now();
                                    next_due = (next_due + frame_interval).max(now);
                                    if !desktop.frame(&tx, frame) {
                                        break;
                                    }
                                }
                                if !desktop.streaming() {
                                    continue;
                                }
                                if let Some((cx, cy, vis, shape)) = outcome.cursor {
                                    emit_cursor_if_changed(
                                        &tx,
                                        &mut last_sent_cursor,
                                        cx,
                                        cy,
                                        vis,
                                        shape,
                                    );
                                }
                            }
                            Err(err) if desktop_unavailable(err.code()) => {
                                dup = None;
                                last_sent_cursor = None;
                                if !desktop.unavailable(&tx, tw, th, ts_us) {
                                    break;
                                }
                                std::thread::sleep(desktop::RETRY);
                            }
                            Err(err) if err.code() == DXGI_ERROR_ACCESS_LOST => {
                                dup = None;
                                std::thread::sleep(Duration::from_millis(120));
                            }
                            Err(_) => {
                                dup = None;
                                std::thread::sleep(Duration::from_millis(200));
                            }
                        }
                    }
                }
            })
            .map_err(|e| format!("failed to spawn DXGI capture thread: {e}"))?;

        Ok((
            Box::new(WindowsCaptureStream {
                stop,
                cfg,
                revision,
            }),
            rx,
        ))
    }

    fn cursor_state(&self, display_id: u32) -> Option<(f64, f64, bool, CursorShape)> {
        let mut pt = POINT::default();
        if unsafe { GetCursorPos(&mut pt) }.is_err() {
            return None;
        }
        let rect = display_rect_for(display_id);
        let w = (rect.right - rect.left).max(1) as f64;
        let h = (rect.bottom - rect.top).max(1) as f64;
        let nx = ((pt.x - rect.left) as f64 / w).clamp(0.0, 1.0);
        let ny = ((pt.y - rect.top) as f64 / h).clamp(0.0, 1.0);
        let (visible, shape) = query_cursor_shape(None);
        Some((nx, ny, visible, shape))
    }

    fn release_all_inputs(&self) {
        if let Some(handle) = self.secure_bridge.current_input_handle() {
            handle.release_all_inputs();
        }
        self.release_tracked_inputs();
    }

    fn inject_input(
        &self,
        display_id: u32,
        event: &RemoteDesktopInputEvent,
        map_primary_modifier: bool,
    ) -> InputResult {
        if !desktop::default_is_input() {
            if desktop::is_session_locked() {
                if let Some(handle) = self.secure_bridge.current_input_handle() {
                    return handle.inject_input(display_id, event, map_primary_modifier);
                }
            }
            self.release_tracked_inputs();
            return InputResult::Ok(None);
        }
        self.flush_pending_default_releases();
        // Never block pure key-up or mouse-button-up releases on UIPI: if an elevated window
        // took focus while a modifier or button was held, we must still clear tracker state
        // and send the release events so keys never stick pressed.
        let is_release_event = matches!(
            event,
            RemoteDesktopInputEvent::Key {
                action: KeyAction::Up,
                ..
            } | RemoteDesktopInputEvent::MouseButton {
                action: MouseButtonAction::Up,
                ..
            }
        );
        if !is_release_event && is_foreground_uipi_blocked(self.self_elevated) {
            return InputResult::UipiBlocked(
                "An elevated administrator window is in the foreground and blocks user-level input injection (UIPI).".into(),
            );
        }

        let rect = display_rect_for(display_id);
        let w = (rect.right - rect.left).max(1) as f64;
        let h = (rect.bottom - rect.top).max(1) as f64;

        match event {
            RemoteDesktopInputEvent::MouseMove { x, y } => {
                let px = rect.left + (x.clamp(0.0, 1.0) * (w - 1.0)).round() as i32;
                let py = rect.top + (y.clamp(0.0, 1.0) * (h - 1.0)).round() as i32;
                let (ax, ay) = to_virtual_desktop_abs(px, py);
                send_inputs(&[mouse_input(
                    ax,
                    ay,
                    0,
                    MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                )]);
                InputResult::Ok(None)
            }
            RemoteDesktopInputEvent::MouseMoveRel { dx, dy } => {
                let mut pt = POINT::default();
                let _ = unsafe { GetCursorPos(&mut pt) };
                let px = (pt.x + dx.round() as i32).clamp(rect.left, rect.right - 1);
                let py = (pt.y + dy.round() as i32).clamp(rect.top, rect.bottom - 1);
                let (ax, ay) = to_virtual_desktop_abs(px, py);
                send_inputs(&[mouse_input(
                    ax,
                    ay,
                    0,
                    MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                )]);
                let nx = ((px - rect.left) as f64 / w).clamp(0.0, 1.0);
                let ny = ((py - rect.top) as f64 / h).clamp(0.0, 1.0);
                let (visible, shape) = query_cursor_shape(None);
                InputResult::Ok(Some((nx, ny, visible, shape)))
            }
            RemoteDesktopInputEvent::MouseButton {
                button,
                action,
                x,
                y,
                modifiers,
            } => {
                let key_plan = self
                    .input_tracker
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .plan_mouse_button(*button, *action, modifiers, map_primary_modifier);
                let mut batch =
                    Vec::with_capacity(key_plan.pre_keys.len() + key_plan.post_keys.len() + 5);
                for ev in key_plan.pre_keys {
                    batch.push(win_key_event_to_input(ev));
                }
                if let (Some(nx), Some(ny)) = (x, y) {
                    let px = rect.left + (nx.clamp(0.0, 1.0) * (w - 1.0)).round() as i32;
                    let py = rect.top + (ny.clamp(0.0, 1.0) * (h - 1.0)).round() as i32;
                    let (ax, ay) = to_virtual_desktop_abs(px, py);
                    batch.push(mouse_input(
                        ax,
                        ay,
                        0,
                        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                    ));
                }
                let (down_flag, up_flag) = match button {
                    MouseButton::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
                    MouseButton::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
                    MouseButton::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
                };
                match action {
                    MouseButtonAction::Down => batch.push(mouse_input(0, 0, 0, down_flag)),
                    MouseButtonAction::Up => batch.push(mouse_input(0, 0, 0, up_flag)),
                    MouseButtonAction::Click => {
                        batch.push(mouse_input(0, 0, 0, down_flag));
                        batch.push(mouse_input(0, 0, 0, up_flag));
                    }
                    MouseButtonAction::DoubleClick => {
                        batch.push(mouse_input(0, 0, 0, down_flag));
                        batch.push(mouse_input(0, 0, 0, up_flag));
                        batch.push(mouse_input(0, 0, 0, down_flag));
                        batch.push(mouse_input(0, 0, 0, up_flag));
                    }
                }
                for ev in key_plan.post_keys {
                    batch.push(win_key_event_to_input(ev));
                }
                send_inputs(&batch);
                InputResult::Ok(None)
            }
            RemoteDesktopInputEvent::Wheel {
                delta_x,
                delta_y,
                x,
                y,
            } => {
                let mut batch = Vec::new();
                if let (Some(nx), Some(ny)) = (x, y) {
                    let px = rect.left + (nx.clamp(0.0, 1.0) * (w - 1.0)).round() as i32;
                    let py = rect.top + (ny.clamp(0.0, 1.0) * (h - 1.0)).round() as i32;
                    let (ax, ay) = to_virtual_desktop_abs(px, py);
                    batch.push(mouse_input(
                        ax,
                        ay,
                        0,
                        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                    ));
                }
                if delta_y.abs() > 0.01 {
                    let amount = ((-delta_y) * (WHEEL_DELTA as f64) / 40.0)
                        .round()
                        .clamp(-12000.0, 12000.0) as i32;
                    batch.push(mouse_input(0, 0, amount as u32, MOUSEEVENTF_WHEEL));
                }
                if delta_x.abs() > 0.01 {
                    let amount = ((*delta_x) * (WHEEL_DELTA as f64) / 40.0)
                        .round()
                        .clamp(-12000.0, 12000.0) as i32;
                    batch.push(mouse_input(0, 0, amount as u32, MOUSEEVENTF_HWHEEL));
                }
                send_inputs(&batch);
                InputResult::Ok(None)
            }
            RemoteDesktopInputEvent::Key {
                code,
                action,
                modifiers,
            } => {
                let ops = self
                    .input_tracker
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .plan_key(code, *action, modifiers, map_primary_modifier);
                if !ops.is_empty() {
                    let batch: Vec<INPUT> = ops.into_iter().map(win_key_event_to_input).collect();
                    send_inputs(&batch);
                }
                InputResult::Ok(None)
            }
            RemoteDesktopInputEvent::Text { text } => {
                let pre_ops = self
                    .input_tracker
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .plan_before_text();
                let mut batch = Vec::with_capacity(pre_ops.len() + text.len() * 2);
                for ev in pre_ops {
                    batch.push(win_key_event_to_input(ev));
                }
                for unit in text.encode_utf16() {
                    batch.push(key_input(0, unit, KEYEVENTF_UNICODE));
                    batch.push(key_input(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                }
                send_inputs(&batch);
                InputResult::Ok(None)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_desktop_access_failures_use_the_waiting_screen() {
        use windows::Win32::Foundation::{E_ACCESSDENIED, E_FAIL};
        use windows::Win32::Graphics::Dxgi::DXGI_ERROR_SESSION_DISCONNECTED;
        for code in [E_ACCESSDENIED, DXGI_ERROR_SESSION_DISCONNECTED] {
            assert!(matches!(
                OpenError::duplication(windows::core::Error::from_hresult(code)),
                OpenError::DesktopUnavailable
            ));
        }
        for code in [E_FAIL, DXGI_ERROR_ACCESS_LOST, DXGI_ERROR_WAIT_TIMEOUT] {
            assert!(!desktop_unavailable(code));
        }
        assert!(matches!(
            OpenError::from("0x80070005".to_string()),
            OpenError::Other(_)
        ));
    }

    #[test]
    fn windows_backend_and_mf_probe_do_not_panic_on_headless_hosts() {
        let backend = WindowsBackend::new();
        assert_eq!(backend.platform_name(), "win32");
        assert!(backend.wait_for_desktop_frame());
        let _displays = backend.list_displays();
        let _hw = backend.hardware_encoder_available();

        // Verify vendor ranking favors NVENC / Quick Sync / AMF over generic MFTs.
        assert!(
            vendor_encoder_priority("NVIDIA H.264 Encoder MFT")
                < vendor_encoder_priority("Generic HW MFT")
        );
        assert!(
            vendor_encoder_priority("Intel Quick Sync Video H.264 Encoder MFT")
                < vendor_encoder_priority("Generic HW MFT")
        );
        assert!(
            vendor_encoder_priority("AMDh264Encoder") < vendor_encoder_priority("Generic HW MFT")
        );

        // If a hardware MF encoder exists on the test host, run an actual encode smoke test.
        if let Some(mut enc) = MediaFoundationH264Encoder::new(320, 180, 30, 1_000_000) {
            let bgra = vec![0x80u8; 320 * 180 * 4];
            let res = enc.encode_bgra(&bgra, 320, 180, 320 * 4, 1_000, true);
            assert!(
                res.is_ok(),
                "MF HW encode should succeed when available: {res:?}"
            );
            enc.update_bitrate(800_000);
        }
    }
}
